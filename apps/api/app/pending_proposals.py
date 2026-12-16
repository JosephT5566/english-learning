"""Store validated drafts in the caller's owner-bound transaction.

Supplying a naive clock value raises ValueError.
"""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import NamedTuple
from uuid import UUID, uuid4

from sqlalchemy import Row, text
from sqlalchemy.orm import Session

from app.config import Settings

_STILL_PENDING = """
    p.owner_id = :owner_id AND p.status = 'pending' AND p.expires_at > :now
    AND NOT EXISTS (
        SELECT 1 FROM learning_cards c
        WHERE c.owner_id = p.owner_id
          AND c.creation_idempotency_key = ANY(p.idempotency_keys)
    )
"""


class TooManyPendingProposals(Exception):
    code = "too_many_pending_proposals"


class ProposalResult(NamedTuple):
    proposal_id: UUID
    created: bool


def _clock(session: Session, now: datetime | None) -> datetime:
    if now is None:
        now = session.execute(text("SELECT clock_timestamp()")).scalar_one()
    if now.utcoffset() is None:
        raise ValueError("now must be timezone-aware")
    return now.astimezone(UTC)


def _canonical_and_hash(drafts: list[dict]) -> tuple[str, str]:
    canonical = json.dumps(drafts, sort_keys=True, separators=(",", ":"))
    return canonical, f"sha256:{hashlib.sha256(canonical.encode()).hexdigest()}"


def find_pending_proposal(
    session: Session,
    owner_id: int,
    deck_id: UUID,
    drafts: list[dict],
    *,
    now: datetime | None = None,
) -> UUID | None:
    """Return the active proposal ID for the same owner, deck, and drafts, if any."""
    _, content_hash = _canonical_and_hash(drafts)
    return session.scalar(
        text(f"""SELECT p.id FROM pending_card_proposals p
                 WHERE {_STILL_PENDING}
                   AND p.deck_id = :deck_id AND p.content_hash = :content_hash"""),
        {
            "owner_id": owner_id,
            "now": _clock(session, now),
            "deck_id": deck_id,
            "content_hash": content_hash,
        },
    )


def create_pending_proposal(
    session: Session,
    owner_id: int,
    deck_id: UUID,
    drafts: list[dict],
    warnings: list[dict],
    settings: Settings,
    *,
    now: datetime | None = None,
) -> ProposalResult:
    """Pass 1-20 drafts already validated and normalized by propose (CardFields/CardDrafts)."""
    canonical, content_hash = _canonical_and_hash(drafts)

    # Owner IDs use the single-bigint advisory lock namespace, currently unused elsewhere.
    # Separate statements after the lock see the previous creator's commit at READ COMMITTED.
    session.execute(
        text("SELECT pg_advisory_xact_lock(:owner_id)"), {"owner_id": owner_id}
    )
    created_at = _clock(session, now)
    params = {
        "owner_id": owner_id,
        "now": created_at,
        "deck_id": deck_id,
        "content_hash": content_hash,
    }
    existing = session.scalar(
        text(f"""SELECT p.id FROM pending_card_proposals p
                 WHERE {_STILL_PENDING}
                   AND p.deck_id = :deck_id AND p.content_hash = :content_hash"""),
        params,
    )
    if existing is not None:
        return ProposalResult(existing, created=False)

    count = session.scalar(
        text(f"SELECT count(*) FROM pending_card_proposals p WHERE {_STILL_PENDING}"),
        params,
    )
    if count >= settings.pending_proposal_max_per_owner:
        raise TooManyPendingProposals

    proposal_id = session.execute(
        text("""
            INSERT INTO pending_card_proposals
                (owner_id, deck_id, drafts, idempotency_keys, warnings,
                 content_hash, created_at, expires_at)
            VALUES (:owner_id, :deck_id, CAST(:drafts AS jsonb), :keys,
                    CAST(:warnings AS jsonb), :content_hash, :now, :expires_at)
            RETURNING id
        """),
        {
            **params,
            "drafts": canonical,
            "keys": [uuid4() for _ in drafts],
            "warnings": json.dumps(warnings),
            "expires_at": created_at
            + timedelta(seconds=settings.pending_proposal_ttl_seconds),
        },
    ).scalar_one()
    return ProposalResult(proposal_id, created=True)


_PROPOSAL_COLUMNS = """
    p.id AS proposal_id, p.deck_id, p.drafts, p.idempotency_keys,
    p.warnings, p.created_at, p.expires_at
"""


def list_pending_proposals(
    session: Session, owner_id: int, *, now: datetime | None = None
) -> list[Row]:
    return list(
        session.execute(
            text(f"""
            SELECT {_PROPOSAL_COLUMNS}
            FROM pending_card_proposals p
            WHERE {_STILL_PENDING}
            ORDER BY p.created_at, p.id
        """),
            {"owner_id": owner_id, "now": _clock(session, now)},
        )
    )


def get_pending_proposal(
    session: Session, owner_id: int, proposal_id: UUID, *, now: datetime | None = None
) -> Row | None:
    return session.execute(
        text(f"""
            SELECT {_PROPOSAL_COLUMNS}
            FROM pending_card_proposals p
            WHERE p.id = :proposal_id AND {_STILL_PENDING}
        """),
        {"owner_id": owner_id, "proposal_id": proposal_id, "now": _clock(session, now)},
    ).one_or_none()


def is_dismissed_proposal(session: Session, owner_id: int, proposal_id: UUID) -> bool:
    found = session.scalar(
        text("""
            SELECT 1 FROM pending_card_proposals p
            WHERE p.id = :proposal_id
              AND p.owner_id = :owner_id
              AND p.status = 'dismissed'
        """),
        {"owner_id": owner_id, "proposal_id": proposal_id},
    )
    return found is not None


def dismiss_pending_proposal(
    session: Session, owner_id: int, proposal_id: UUID, *, now: datetime | None = None
) -> bool:
    changed = session.scalar(
        text(f"""
            UPDATE pending_card_proposals p
            SET status = 'dismissed', dismissed_at = :now
            WHERE p.id = :proposal_id AND {_STILL_PENDING}
            RETURNING p.id
        """),
        {"owner_id": owner_id, "proposal_id": proposal_id, "now": _clock(session, now)},
    )
    return changed is not None
