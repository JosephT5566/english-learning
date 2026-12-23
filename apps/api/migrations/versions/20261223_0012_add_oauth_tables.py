"""Add OAuth 2.1 foundation tables outside product RLS.

Revision ID: 20261223_0012
Revises: 20261216_0011
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "20261223_0012"
down_revision: str | Sequence[str] | None = "20261216_0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Runtime DML grants inherit the migration role's existing default privileges.
    op.create_table(
        "oauth_clients",
        sa.Column("client_id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("client_name", sa.Text()),
        sa.Column("redirect_uris", postgresql.JSONB(), nullable=False),
        sa.Column("token_endpoint_auth_method", sa.Text(), nullable=False),
        sa.Column("client_secret_hash", sa.LargeBinary()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "token_endpoint_auth_method IN ('none', 'client_secret_post')",
            name="ck_oauth_clients_auth_method",
        ),
        sa.CheckConstraint(
            "client_secret_hash IS NULL OR octet_length(client_secret_hash) = 32",
            name="ck_oauth_clients_secret_hash",
        ),
    )
    op.create_index("ix_oauth_clients_created_at", "oauth_clients", ["created_at"])

    op.create_table(
        "oauth_authorization_requests",
        sa.Column("request_id_hash", sa.LargeBinary(), primary_key=True),
        sa.Column(
            "client_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("oauth_clients.client_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("redirect_uri", sa.Text(), nullable=False),
        sa.Column("state", sa.Text()),
        sa.Column("code_challenge", sa.Text(), nullable=False),
        sa.Column("resource", sa.Text(), nullable=False),
        sa.Column("scopes", sa.Text(), nullable=False),
        sa.Column("status", sa.Text(), nullable=False),
        sa.Column(
            "user_id",
            sa.BigInteger(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("decided_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "octet_length(request_id_hash) = 32",
            name="ck_oauth_authorization_requests_hash",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'denied')",
            name="ck_oauth_authorization_requests_status",
        ),
    )
    op.create_index(
        "ix_oauth_authorization_requests_expires_at",
        "oauth_authorization_requests",
        ["expires_at"],
    )

    op.create_table(
        "oauth_grants",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            sa.BigInteger(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "client_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("oauth_clients.client_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("resource", sa.Text(), nullable=False),
        sa.Column("scopes", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_refreshed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("idle_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("absolute_expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column("revoked_reason", sa.Text()),
        sa.CheckConstraint(
            "revoked_reason IN ('user', 'reuse', 'code_reuse', 'allowlist', 'client', 'operator')",
            name="ck_oauth_grants_reason",
        ),
        sa.CheckConstraint(
            "(revoked_at IS NULL) = (revoked_reason IS NULL)",
            name="ck_oauth_grants_revocation",
        ),
        sa.CheckConstraint(
            "created_at <= last_refreshed_at AND last_refreshed_at < idle_expires_at "
            "AND idle_expires_at <= absolute_expires_at",
            name="ck_oauth_grants_expiry",
        ),
    )
    op.create_index("ix_oauth_grants_user", "oauth_grants", ["user_id"])

    op.create_table(
        "oauth_authorization_codes",
        sa.Column("code_hash", sa.LargeBinary(), primary_key=True),
        sa.Column(
            "request_id_hash",
            sa.LargeBinary(),
            sa.ForeignKey(
                "oauth_authorization_requests.request_id_hash", ondelete="RESTRICT"
            ),
            nullable=False,
        ),
        sa.Column(
            "client_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("oauth_clients.client_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.BigInteger(),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("redirect_uri", sa.Text(), nullable=False),
        sa.Column("code_challenge", sa.Text(), nullable=False),
        sa.Column("resource", sa.Text(), nullable=False),
        sa.Column("scopes", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True)),
        sa.Column(
            "grant_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("oauth_grants.id", ondelete="SET NULL"),
        ),
        sa.CheckConstraint(
            "octet_length(code_hash) = 32",
            name="ck_oauth_authorization_codes_hash",
        ),
    )
    op.create_index(
        "ix_oauth_authorization_codes_expires_at",
        "oauth_authorization_codes",
        ["expires_at"],
    )

    op.create_table(
        "oauth_access_tokens",
        sa.Column("token_hash", sa.LargeBinary(), primary_key=True),
        sa.Column(
            "grant_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("oauth_grants.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "octet_length(token_hash) = 32",
            name="ck_oauth_access_tokens_hash",
        ),
    )
    op.create_index("ix_oauth_access_tokens_grant", "oauth_access_tokens", ["grant_id"])
    op.create_index(
        "ix_oauth_access_tokens_expires", "oauth_access_tokens", ["expires_at"]
    )

    op.create_table(
        "oauth_refresh_tokens",
        sa.Column("token_hash", sa.LargeBinary(), primary_key=True),
        sa.Column(
            "grant_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("oauth_grants.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("issued_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("rotated_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "octet_length(token_hash) = 32",
            name="ck_oauth_refresh_tokens_hash",
        ),
        sa.CheckConstraint(
            "rotated_at IS NULL OR rotated_at >= issued_at",
            name="ck_oauth_refresh_tokens_rotation",
        ),
    )
    op.create_index(
        "uq_oauth_refresh_current",
        "oauth_refresh_tokens",
        ["grant_id"],
        unique=True,
        postgresql_where=sa.text("rotated_at IS NULL"),
    )
    op.create_index(
        "ix_oauth_refresh_tokens_grant", "oauth_refresh_tokens", ["grant_id"]
    )


def downgrade() -> None:
    op.drop_table("oauth_refresh_tokens")
    op.drop_table("oauth_access_tokens")
    op.drop_table("oauth_authorization_codes")
    op.drop_table("oauth_grants")
    op.drop_table("oauth_authorization_requests")
    op.drop_table("oauth_clients")
