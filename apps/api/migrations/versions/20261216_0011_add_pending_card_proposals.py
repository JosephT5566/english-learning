"""Add owner-scoped pending card proposals.

Revision ID: 20261216_0011
Revises: 20261202_0010
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261216_0011"
down_revision = "20261202_0010"
branch_labels = None
depends_on = None

OWNER_PREDICATE = "owner_id = NULLIF(current_setting('app.user_id', true), '')::bigint"


def upgrade() -> None:
    op.create_table(
        "pending_card_proposals",
        sa.Column(
            "id",
            sa.UUID(),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "owner_id", sa.BigInteger(), sa.ForeignKey("users.id"), nullable=False
        ),
        sa.Column("deck_id", sa.UUID(), nullable=False),
        sa.Column("drafts", postgresql.JSONB(), nullable=False),
        sa.Column("idempotency_keys", postgresql.ARRAY(sa.UUID()), nullable=False),
        sa.Column("warnings", postgresql.JSONB(), nullable=False),
        sa.Column("content_hash", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("dismissed_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(
            ["deck_id", "owner_id"],
            ["learning_decks.id", "learning_decks.owner_id"],
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'dismissed')",
            name="ck_pending_card_proposals_status",
        ),
        sa.CheckConstraint(
            "expires_at > created_at", name="ck_pending_card_proposals_expiry"
        ),
        sa.CheckConstraint(
            "cardinality(idempotency_keys) = jsonb_array_length(drafts)",
            name="ck_pending_card_proposals_key_count",
        ),
    )
    op.create_index(
        "ix_pending_card_proposals_owner_status_expiry",
        "pending_card_proposals",
        ["owner_id", "status", "expires_at"],
    )
    op.create_index(
        "ix_pending_card_proposals_dedup",
        "pending_card_proposals",
        ["owner_id", "deck_id", "content_hash"],
    )
    # Runtime DML grants inherit the migration role's default privileges.
    op.execute("ALTER TABLE pending_card_proposals ENABLE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY pending_card_proposals_owner_isolation ON pending_card_proposals FOR ALL "
        f"USING ({OWNER_PREDICATE}) WITH CHECK ({OWNER_PREDICATE})"
    )


def downgrade() -> None:
    op.drop_table("pending_card_proposals")
