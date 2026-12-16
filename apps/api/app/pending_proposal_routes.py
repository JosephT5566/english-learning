"""Owner-scoped REST routes for reading and dismissing pending card proposals."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response, status
from pydantic import BaseModel, ValidationError
from sqlalchemy import Row
from sqlalchemy.orm import Session

from app.assistant.propose import duplicate_term_warnings, load_active_deck_terms
from app.auth import CurrentUserDependency
from app.database import database_session
from app.errors import ApiError
from app.pending_proposals import (
    dismiss_pending_proposal,
    get_pending_proposal,
    is_dismissed_proposal,
    list_pending_proposals,
)
from app.reads import _reject_unknown_filters
from app.writes import CardDrafts, CardFields

router = APIRouter(prefix="/v1/card-proposals")
SessionDependency = Annotated[Session, Depends(database_session, scope="function")]


class CardProposalWarning(BaseModel):
    code: Literal["duplicate_term"]
    term: str
    draft_index: int
    existing_card_ids: list[str]


class CardProposalItem(BaseModel):
    idempotency_key: UUID
    fields: CardFields


class CardProposal(BaseModel):
    proposal_id: UUID
    deck_id: UUID
    created_at: datetime
    expires_at: datetime
    cards: list[CardProposalItem]
    warnings: list[CardProposalWarning]


class CardProposalList(BaseModel):
    items: list[CardProposal]


def _proposal_not_found() -> ApiError:
    return ApiError(
        status_code=status.HTTP_404_NOT_FOUND,
        code="card_proposal_not_found",
        message="The requested card proposal was not found.",
    )


def _corrupt_proposal_error() -> ApiError:
    return ApiError(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        code="internal_error",
        message="An unexpected error occurred.",
    )


def _build_proposal(
    session: Session,
    owner_id: int,
    row: Row,
    deck_terms_cache: dict[UUID, dict[str, list[str]]] | None = None,
) -> CardProposal:
    try:
        drafts = CardDrafts.model_validate({"cards": row.drafts}).cards
        keys = row.idempotency_keys
        if not isinstance(keys, (list, tuple)) or len(keys) != len(drafts):
            raise ValueError("corrupt proposal idempotency keys")
        cards = [
            CardProposalItem(idempotency_key=key, fields=fields)
            for key, fields in zip(keys, drafts, strict=True)
        ]
        if len({item.idempotency_key for item in cards}) != len(cards):
            raise ValueError("duplicate proposal idempotency keys")
    except (ValidationError, TypeError, ValueError):
        raise _corrupt_proposal_error() from None

    deck_id = row.deck_id
    if deck_terms_cache is None:
        existing_by_term = load_active_deck_terms(session, owner_id, deck_id)
    else:
        existing_by_term = deck_terms_cache.get(deck_id)
        if existing_by_term is None:
            existing_by_term = load_active_deck_terms(session, owner_id, deck_id)
            deck_terms_cache[deck_id] = existing_by_term
    warnings = [
        CardProposalWarning.model_validate(warning)
        for warning in duplicate_term_warnings(drafts, existing_by_term)
    ]
    return CardProposal(
        proposal_id=row.proposal_id,
        deck_id=deck_id,
        created_at=row.created_at,
        expires_at=row.expires_at,
        cards=cards,
        warnings=warnings,
    )


@router.get("", response_model=CardProposalList)
def list_card_proposals(
    request: Request,
    user: CurrentUserDependency,
    session: SessionDependency,
) -> CardProposalList:
    _reject_unknown_filters(request, set())
    rows = list_pending_proposals(session, user.id)
    deck_terms_cache: dict[UUID, dict[str, list[str]]] = {}
    items = [_build_proposal(session, user.id, row, deck_terms_cache) for row in rows]
    return CardProposalList(items=items)


@router.get("/{proposal_id}", response_model=CardProposal)
def get_card_proposal(
    proposal_id: UUID,
    request: Request,
    user: CurrentUserDependency,
    session: SessionDependency,
) -> CardProposal:
    _reject_unknown_filters(request, set())
    row = get_pending_proposal(session, user.id, proposal_id)
    if row is None:
        raise _proposal_not_found()
    return _build_proposal(session, user.id, row)


@router.post("/{proposal_id}/dismiss", status_code=status.HTTP_204_NO_CONTENT)
def dismiss_card_proposal(
    proposal_id: UUID,
    request: Request,
    user: CurrentUserDependency,
    session: SessionDependency,
) -> Response:
    _reject_unknown_filters(request, set())
    if not dismiss_pending_proposal(
        session, user.id, proposal_id
    ) and not is_dismissed_proposal(session, user.id, proposal_id):
        raise _proposal_not_found()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
