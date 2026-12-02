"""Add owner-scoped dialogue cache and daily generation usage.

Revision ID: 20261202_0010
Revises: 20261117_0009
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261202_0010"
down_revision: str | Sequence[str] | None = "20261117_0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OWNER_PREDICATE = "owner_id = NULLIF(current_setting('app.user_id', true), '')::bigint"


def upgrade() -> None:
    op.create_table(
        "review_dialogue_cache",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "owner_id", sa.BigInteger(), sa.ForeignKey("users.id"), nullable=False
        ),
        sa.Column("card_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("prompt_version", sa.Text(), nullable=False),
        sa.Column("model", sa.Text(), nullable=False),
        sa.Column("payload", postgresql.JSONB(), nullable=False),
        sa.Column("generated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("invalidated_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(
            ["card_id", "owner_id"],
            ["learning_cards.id", "learning_cards.owner_id"],
            ondelete="CASCADE",
        ),
        sa.CheckConstraint(
            "expires_at = generated_at + interval '7 days'",
            name="ck_review_dialogue_cache_expiry",
        ),
    )
    op.create_index(
        "uq_review_dialogue_cache_active",
        "review_dialogue_cache",
        ["owner_id", "card_id", "prompt_version"],
        unique=True,
        postgresql_where=sa.text("invalidated_at IS NULL"),
    )
    op.create_table(
        "dialogue_generation_usage",
        sa.Column(
            "owner_id", sa.BigInteger(), sa.ForeignKey("users.id"), primary_key=True
        ),
        sa.Column("usage_date", sa.Date(), primary_key=True),
        sa.Column(
            "generated_count", sa.Integer(), nullable=False, server_default=sa.text("0")
        ),
        sa.CheckConstraint(
            "generated_count >= 0", name="ck_dialogue_generation_usage_nonnegative"
        ),
    )
    # Runtime DML grants inherit the migration role's default privileges.
    for table in ("review_dialogue_cache", "dialogue_generation_usage"):
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY {table}_owner_isolation ON {table} FOR ALL "
            f"USING ({OWNER_PREDICATE}) WITH CHECK ({OWNER_PREDICATE})"
        )


def downgrade() -> None:
    op.drop_table("dialogue_generation_usage")
    op.drop_table("review_dialogue_cache")
