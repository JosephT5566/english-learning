"""PostgreSQL integration tests for the OAuth 2.1 foundation migration."""

import os
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import LargeBinary, create_engine, inspect, text

from tests.integration.rls import grant_restricted_role, restricted_connection

pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_POSTGRES_INTEGRATION_TESTS") != "1",
        reason="set RUN_POSTGRES_INTEGRATION_TESTS=1 to run PostgreSQL integration tests",
    ),
]

ALEMBIC_CONFIG_PATH = Path(__file__).parents[2] / "alembic.ini"
PROPOSAL_REVISION = "20261216_0011"
OAUTH_TABLES = (
    "oauth_clients",
    "oauth_authorization_requests",
    "oauth_authorization_codes",
    "oauth_grants",
    "oauth_access_tokens",
    "oauth_refresh_tokens",
)


def _check_texts(inspector, table_name: str) -> list[str]:
    return [
        " ".join(str(check["sqltext"]).lower().split())
        for check in inspector.get_check_constraints(table_name)
    ]


def _has_index_on(inspector, table_name: str, columns: list[str]) -> bool:
    return any(
        index["column_names"] == columns for index in inspector.get_indexes(table_name)
    )


def test_oauth_migration_schema_grants_rls_and_reversibility(
    monkeypatch: pytest.MonkeyPatch,
    temporary_database_url: str,
) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", temporary_database_url)
    config = Config(ALEMBIC_CONFIG_PATH)
    engine = create_engine(temporary_database_url)

    try:
        command.upgrade(config, PROPOSAL_REVISION)
        grant_restricted_role(engine)
        with engine.begin() as connection:
            connection.exec_driver_sql(
                "ALTER DEFAULT PRIVILEGES IN SCHEMA public "
                "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_rls_test"
            )

        command.upgrade(config, "head")
        inspector = inspect(engine)
        table_names = set(inspector.get_table_names())
        assert set(OAUTH_TABLES).issubset(table_names)

        # Columns for each of the six OAuth tables.
        assert {c["name"] for c in inspector.get_columns("oauth_clients")} >= {
            "client_id",
            "client_name",
            "redirect_uris",
            "token_endpoint_auth_method",
            "client_secret_hash",
            "created_at",
            "last_used_at",
        }
        assert {
            c["name"] for c in inspector.get_columns("oauth_authorization_requests")
        } >= {
            "request_id_hash",
            "client_id",
            "redirect_uri",
            "state",
            "code_challenge",
            "resource",
            "scopes",
            "status",
            "user_id",
            "created_at",
            "expires_at",
            "decided_at",
        }
        assert {
            c["name"] for c in inspector.get_columns("oauth_authorization_codes")
        } >= {
            "code_hash",
            "request_id_hash",
            "client_id",
            "user_id",
            "redirect_uri",
            "code_challenge",
            "resource",
            "scopes",
            "expires_at",
            "used_at",
            "grant_id",
        }
        assert {c["name"] for c in inspector.get_columns("oauth_grants")} >= {
            "id",
            "user_id",
            "client_id",
            "resource",
            "scopes",
            "created_at",
            "last_refreshed_at",
            "idle_expires_at",
            "absolute_expires_at",
            "revoked_at",
            "revoked_reason",
        }
        assert {c["name"] for c in inspector.get_columns("oauth_access_tokens")} >= {
            "token_hash",
            "grant_id",
            "expires_at",
        }
        assert {c["name"] for c in inspector.get_columns("oauth_refresh_tokens")} >= {
            "token_hash",
            "grant_id",
            "issued_at",
            "rotated_at",
        }

        # Hash PKs are LargeBinary (BYTEA) with octet_length = 32 checks.
        for table_name, pk_col in (
            ("oauth_authorization_requests", "request_id_hash"),
            ("oauth_authorization_codes", "code_hash"),
            ("oauth_access_tokens", "token_hash"),
            ("oauth_refresh_tokens", "token_hash"),
        ):
            assert inspector.get_pk_constraint(table_name)["constrained_columns"] == [
                pk_col
            ]
            columns = {c["name"]: c for c in inspector.get_columns(table_name)}
            assert isinstance(columns[pk_col]["type"], LargeBinary)
            checks = _check_texts(inspector, table_name)
            assert any(f"octet_length({pk_col}) = 32" in check for check in checks), (
                f"missing 32-byte hash check on {table_name}.{pk_col}: {checks}"
            )

        # Check constraints on auth method, request status, and grant revocation.
        client_checks = _check_texts(inspector, "oauth_clients")
        assert any(
            "token_endpoint_auth_method" in check
            and "'none'" in check
            and "'client_secret_post'" in check
            for check in client_checks
        )

        request_checks = _check_texts(inspector, "oauth_authorization_requests")
        assert any(
            "status" in check
            and "'pending'" in check
            and "'approved'" in check
            and "'denied'" in check
            for check in request_checks
        )

        grant_checks = _check_texts(inspector, "oauth_grants")
        assert any(
            "revoked_reason" in check
            and all(
                f"'{reason}'" in check
                for reason in (
                    "user",
                    "reuse",
                    "code_reuse",
                    "allowlist",
                    "client",
                    "operator",
                )
            )
            for check in grant_checks
        )
        assert any(
            "revoked_at is null" in check and "revoked_reason is null" in check
            for check in grant_checks
        )

        # Foreign keys (including CASCADE on token tables).
        req_fks = {
            (tuple(fk["constrained_columns"]), fk["referred_table"])
            for fk in inspector.get_foreign_keys("oauth_authorization_requests")
        }
        assert (("client_id",), "oauth_clients") in req_fks
        assert (("user_id",), "users") in req_fks

        code_fks = {
            (tuple(fk["constrained_columns"]), fk["referred_table"])
            for fk in inspector.get_foreign_keys("oauth_authorization_codes")
        }
        assert (("request_id_hash",), "oauth_authorization_requests") in code_fks

        grant_fks = {
            (tuple(fk["constrained_columns"]), fk["referred_table"])
            for fk in inspector.get_foreign_keys("oauth_grants")
        }
        assert (("user_id",), "users") in grant_fks
        assert (("client_id",), "oauth_clients") in grant_fks

        for token_table in ("oauth_access_tokens", "oauth_refresh_tokens"):
            token_fks = inspector.get_foreign_keys(token_table)
            assert any(
                fk["constrained_columns"] == ["grant_id"]
                and fk["referred_table"] == "oauth_grants"
                and fk["options"].get("ondelete") == "CASCADE"
                for fk in token_fks
            )

        # Indexes and partial unique current refresh token per grant.
        assert _has_index_on(inspector, "oauth_clients", ["created_at"])
        assert _has_index_on(inspector, "oauth_authorization_requests", ["expires_at"])
        assert _has_index_on(inspector, "oauth_authorization_codes", ["expires_at"])
        assert _has_index_on(inspector, "oauth_grants", ["user_id"])
        assert _has_index_on(inspector, "oauth_access_tokens", ["grant_id"])
        assert _has_index_on(inspector, "oauth_access_tokens", ["expires_at"])
        assert _has_index_on(inspector, "oauth_refresh_tokens", ["grant_id"])

        refresh_indexes = inspector.get_indexes("oauth_refresh_tokens")
        assert any(
            idx["unique"]
            and idx["column_names"] == ["grant_id"]
            and "rotated_at IS NULL"
            in str(idx.get("dialect_options", {}).get("postgresql_where", ""))
            for idx in refresh_indexes
        )

        # All six tables are outside product RLS and inherit runtime DML grants.
        with restricted_connection(engine) as connection:
            flags = (
                connection.execute(
                    text(
                        "SELECT relrowsecurity FROM pg_class WHERE relname = ANY(:tables)"
                    ),
                    {"tables": list(OAUTH_TABLES)},
                )
                .scalars()
                .all()
            )
            assert flags == [False] * len(OAUTH_TABLES)
            for table_name in OAUTH_TABLES:
                assert (
                    connection.execute(
                        text(f"SELECT count(*) FROM {table_name}")
                    ).scalar_one()
                    == 0
                )
                for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
                    assert connection.execute(
                        text(
                            "SELECT has_table_privilege(current_user, :table, :privilege)"
                        ),
                        {"table": table_name, "privilege": privilege},
                    ).scalar_one()

        # Downgrade drops the six tables; re-upgrade restores them.
        command.downgrade(config, PROPOSAL_REVISION)
        assert not (set(OAUTH_TABLES) & set(inspect(engine).get_table_names()))

        command.upgrade(config, "head")
        assert set(OAUTH_TABLES).issubset(set(inspect(engine).get_table_names()))
    finally:
        engine.dispose()
