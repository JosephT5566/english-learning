"""Authenticated HTTP transport for the MCP server."""

import logging
import unicodedata
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from uuid import UUID

from fastapi import APIRouter, Request, Response
from mcp.server.context import ServerRequestContext
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.types import Message, Receive, Scope, Send

from app.assistant.propose import ProposalResult, propose_cards
from app.assistant.tools import (
    AssistantDeadlineExceeded,
    SessionTools,
    set_query_budget,
)
from app.config import Settings
from app.database import bind_owner
from app.errors import ApiError, error_response
from app.oauth import McpPrincipalDependency
from app.pending_proposals import (
    TooManyPendingProposals,
    create_pending_proposal,
    find_pending_proposal,
)
from app.rate_limit import MCP_READ_TOOLS, PROPOSE_CARDS, RateLimiter
from app.request_context import emit_operational_event
from app.writes import CardFields

router = APIRouter()

PROPOSAL_SAVED_MESSAGE = (
    "Open Pending Proposals in the app to review and confirm these draft cards."
)

# The SDK includes raw request headers in these warnings.
logging.getLogger("mcp.server.transport_security").addFilter(
    lambda record: (
        not record.getMessage().startswith(
            ("Invalid Host header:", "Invalid Origin header:")
        )
    )
)


def _normalize_nfc(value: object) -> object:
    if isinstance(value, str):
        return unicodedata.normalize("NFC", value)
    if isinstance(value, list):
        return [_normalize_nfc(item) for item in value]
    if isinstance(value, dict):
        return {key: _normalize_nfc(item) for key, item in value.items()}
    return value


def _dump_drafts(cards: list[CardFields]) -> list[dict]:
    fields = set(CardFields.model_fields)
    return [card.model_dump(mode="json", include=fields) for card in cards]


def _ok_proposal_result(proposal_id: UUID, proposal: ProposalResult) -> dict:
    return {
        "status": "ok",
        "proposal_id": str(proposal_id),
        "deck_id": proposal["deck_id"],
        "card_count": proposal["card_count"],
        "warnings": proposal["warnings"],
        "message": PROPOSAL_SAVED_MESSAGE,
    }


def _execute_propose_cards(
    session: Session,
    owner_id: int,
    arguments: dict,
    deadline: float,
    settings: Settings,
    limiter: RateLimiter,
    request_id: str,
) -> dict:
    normalized_arguments = {
        **arguments,
        "cards": _normalize_nfc(arguments["cards"]),
    }

    # Step 1: validate deck ownership, compute duplicate warnings, and resolve
    # exhausted-budget dedup hits inside a read-only transaction.
    try:
        set_query_budget(session, deadline, readonly=True)
        proposal = propose_cards(session, owner_id, normalized_arguments)
        if not isinstance(proposal, ProposalResult):
            return proposal

        deck_id = UUID(proposal["deck_id"])
        drafts = _dump_drafts(proposal.drafts)
        warnings = proposal["warnings"]

        if limiter.peek(owner_id, PROPOSE_CARDS) is not None:
            existing_id = find_pending_proposal(session, owner_id, deck_id, drafts)
            if existing_id is not None:
                return _ok_proposal_result(existing_id, proposal)
            emit_operational_event(
                {
                    "event": "rate_limited",
                    "request_id": request_id,
                    "entry": "mcp_tool",
                    "tool": "propose_cards",
                    "budget": PROPOSE_CARDS,
                }
            )
            raise ApiError(
                status_code=429,
                code="rate_limited",
                message="Too many requests were received.",
                retryable=True,
            )
    except ValidationError:
        return {"error": "invalid_tool_call"}
    except SQLAlchemyError as error:
        if getattr(getattr(error, "orig", None), "sqlstate", None) == "57014":
            raise AssistantDeadlineExceeded() from None
        raise
    finally:
        session.rollback()

    # Step 2: persist the validated drafts in a separate short writable transaction.
    # bind_owner reapplies transaction-local app.user_id via Session.after_begin.
    try:
        set_query_budget(session, deadline, readonly=False)
        stored = create_pending_proposal(
            session, owner_id, deck_id, drafts, warnings, settings
        )
        session.commit()
    except TooManyPendingProposals:
        session.rollback()
        return {"error": TooManyPendingProposals.code}
    except SQLAlchemyError as error:
        session.rollback()
        if getattr(getattr(error, "orig", None), "sqlstate", None) == "57014":
            raise AssistantDeadlineExceeded() from None
        raise
    except Exception:
        session.rollback()
        raise

    if stored.created:
        limiter.consume(owner_id, PROPOSE_CARDS)
        emit_operational_event(
            {
                "event": "mcp_proposal_created",
                "request_id": request_id,
                "proposal_id": str(stored.proposal_id),
                "card_count": proposal["card_count"],
                "warning_count": len(warnings),
            }
        )
    return _ok_proposal_result(stored.proposal_id, proposal)


@contextmanager
def open_http_tools(
    context: ServerRequestContext,
) -> Iterator[Callable[[str, dict, float], dict]]:
    request = context.request
    owner_id = (
        getattr(request.state, "mcp_owner_id", None)
        if isinstance(request, Request)
        else None
    )
    if type(owner_id) is not int or owner_id <= 0:
        raise ValueError("MCP tool execution requires an authenticated owner")

    state = request.app.state
    with state.database_session_factory() as session:
        bind_owner(session, owner_id)
        limiter = state.rate_limiter
        tools = SessionTools(
            session,
            owner_id,
            state.settings,
            state.embedding_provider,
            rate_limiter=limiter,
            query_embedding_cache=state.query_embedding_cache,
            entry="mcp_tool",
        )

        def execute(name: str, arguments: dict, deadline: float) -> dict:
            if name == "propose_cards":
                return _execute_propose_cards(
                    session,
                    owner_id,
                    arguments,
                    deadline,
                    state.settings,
                    limiter,
                    str(request.state.request_id),
                )
            if (
                name in {"get_due_cards", "get_review_stats"}
                and limiter.check(owner_id, MCP_READ_TOOLS) is not None
            ):
                emit_operational_event(
                    {
                        "event": "rate_limited",
                        "request_id": str(request.state.request_id),
                        "entry": "mcp_tool",
                        "tool": name,
                        "budget": MCP_READ_TOOLS,
                    }
                )
                raise ApiError(
                    status_code=429,
                    code="rate_limited",
                    message="Too many requests were received.",
                    retryable=True,
                )
            return tools(name, arguments, deadline)

        yield execute


class MCPResponse(Response):
    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        suppressed = False

        # Relies on StreamableHTTPSessionManager(..., json_response=True) so
        # call_tool completes before http.response.start is emitted.
        async def guarded_send(message: Message) -> None:
            nonlocal suppressed
            if message["type"] == "http.response.start":
                required_scope = getattr(
                    Request(scope).state, "mcp_insufficient_scope", None
                )
                if isinstance(required_scope, str):
                    suppressed = True
                    return
            if suppressed:
                return
            await send(message)

        # Delegate directly so the SDK request retains the FastAPI app in scope.
        await scope["app"].state.mcp_http_handler(scope, receive, guarded_send)

        if suppressed:
            request = Request(scope)
            required_scope = request.state.mcp_insufficient_scope
            issuer = request.app.state.settings.mcp_oauth_issuer_url
            www_authenticate = (
                f'Bearer error="insufficient_scope", '
                f'scope="{required_scope}", '
                f'resource_metadata="{issuer}/.well-known/oauth-protected-resource/mcp"'
            )
            response = error_response(
                request,
                status_code=403,
                code="insufficient_scope",
                message="The access token does not include the required scope.",
                headers={"WWW-Authenticate": www_authenticate},
            )
            await response(scope, receive, send)


@router.api_route("/mcp", methods=["POST", "GET", "DELETE"], include_in_schema=False)
async def mcp_http(request: Request, principal: McpPrincipalDependency) -> Response:
    request.state.mcp_owner_id = principal.user.id
    request.state.mcp_scopes = principal.scopes
    # FastAPI closes the auth session before the SDK reads the request body.
    return MCPResponse()
