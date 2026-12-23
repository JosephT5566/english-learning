import importlib.util
import inspect
from pathlib import Path

MIGRATIONS_DIR = Path(__file__).parents[2] / "migrations" / "versions"
OAUTH_TABLES = (
    "oauth_clients",
    "oauth_authorization_requests",
    "oauth_authorization_codes",
    "oauth_grants",
    "oauth_access_tokens",
    "oauth_refresh_tokens",
)


def _load_oauth_migration():
    candidates = sorted(MIGRATIONS_DIR.glob("*oauth*.py"))
    assert len(candidates) == 1, f"expected one oauth migration, found {candidates}"
    path = candidates[0]
    spec = importlib.util.spec_from_file_location("oauth_migration", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_oauth_migration_revises_pending_proposals_and_manages_six_tables() -> None:
    module = _load_oauth_migration()

    assert module.down_revision == "20261216_0011"

    upgrade_source = inspect.getsource(module.upgrade)
    downgrade_source = inspect.getsource(module.downgrade)

    for table_name in OAUTH_TABLES:
        assert (
            f'"{table_name}"' in upgrade_source or f"'{table_name}'" in upgrade_source
        )
        assert (
            f'"{table_name}"' in downgrade_source
            or f"'{table_name}'" in downgrade_source
        )
