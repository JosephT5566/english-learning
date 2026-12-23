from pathlib import Path

import pytest

from app.config import (
    AppEnvironment,
    ConfigurationError,
    load_settings,
)

CONFIG_ENVIRONMENT_VARIABLES = (
    "APP_ENV",
    "LOG_LEVEL",
    "DATABASE_URL",
    "DATABASE_CONNECT_TIMEOUT_SECONDS",
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_ALLOWED_EMAILS",
    "CORS_ALLOWED_ORIGINS",
    "MCP_ALLOWED_HOSTS",
    "MCP_ALLOWED_ORIGINS",
    "MCP_OAUTH_ENABLED",
    "MCP_OAUTH_ISSUER_URL",
    "OAUTH_CONSENT_FRONTEND_ORIGIN",
    "OAUTH_CONSENT_FRONTEND_BASE_PATH",
    "OAUTH_ACCESS_TTL_SECONDS",
    "OAUTH_REFRESH_IDLE_TTL_SECONDS",
    "OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS",
    "OAUTH_REFRESH_REUSE_GRACE_SECONDS",
    "OAUTH_AUTHORIZATION_REQUEST_TTL_SECONDS",
    "OAUTH_AUTHORIZATION_CODE_TTL_SECONDS",
    "OAUTH_DCR_MAX_CLIENTS",
    "OAUTH_DCR_REGISTRATIONS_PER_HOUR",
    "OAUTH_DCR_STALE_CLIENT_DAYS",
)


@pytest.fixture(autouse=True)
def isolate_configuration(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    for variable_name in CONFIG_ENVIRONMENT_VARIABLES:
        monkeypatch.delenv(variable_name, raising=False)
    monkeypatch.chdir(tmp_path)


def _set_valid_production_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv(
        "DATABASE_URL",
        "postgresql+psycopg://api_user:production_password@db.example:5432/app"
        "?sslmode=verify-full",
    )
    monkeypatch.setenv("GOOGLE_OAUTH_CLIENT_ID", "production-client-id")
    monkeypatch.setenv("GOOGLE_ALLOWED_EMAILS", "user@example.test")
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", '["https://app.example.com"]')


def _enable_valid_oauth(
    monkeypatch: pytest.MonkeyPatch,
    *,
    issuer: str = "https://api.example.com",
    consent_origin: str = "http://localhost:5173",
) -> None:
    monkeypatch.setenv("MCP_OAUTH_ENABLED", "true")
    monkeypatch.setenv("MCP_OAUTH_ISSUER_URL", issuer)
    monkeypatch.setenv("OAUTH_CONSENT_FRONTEND_ORIGIN", consent_origin)


def test_mcp_oauth_defaults_in_local() -> None:
    settings = load_settings()

    assert settings.app_env is AppEnvironment.LOCAL
    assert settings.mcp_oauth_enabled is False
    assert settings.mcp_oauth_issuer_url is None
    assert settings.oauth_consent_frontend_origin is None
    assert settings.oauth_consent_frontend_base_path == ""
    assert settings.oauth_access_ttl_seconds == 900
    assert settings.oauth_refresh_idle_ttl_seconds == 2592000
    assert settings.oauth_refresh_absolute_ttl_seconds == 7776000
    assert settings.oauth_refresh_reuse_grace_seconds == 10
    assert settings.oauth_authorization_request_ttl_seconds == 600
    assert settings.oauth_authorization_code_ttl_seconds == 60
    assert settings.oauth_dcr_max_clients == 200
    assert settings.oauth_dcr_registrations_per_hour == 30
    assert settings.oauth_dcr_stale_client_days == 30


def test_mcp_oauth_disabled_by_default_preserves_production_startup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_valid_production_env(monkeypatch)

    settings = load_settings()

    assert settings.app_env is AppEnvironment.PRODUCTION
    assert settings.mcp_oauth_enabled is False
    assert settings.mcp_oauth_issuer_url is None
    assert settings.oauth_consent_frontend_origin is None


def test_mcp_oauth_enabled_requires_issuer_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MCP_OAUTH_ENABLED", "true")
    monkeypatch.setenv("OAUTH_CONSENT_FRONTEND_ORIGIN", "http://localhost:5173")

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    assert "MCP_OAUTH_ISSUER_URL" in str(captured_error.value)


def test_mcp_oauth_enabled_requires_consent_frontend_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MCP_OAUTH_ENABLED", "true")
    monkeypatch.setenv("MCP_OAUTH_ISSUER_URL", "https://api.example.com")

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    assert "OAUTH_CONSENT_FRONTEND_ORIGIN" in str(captured_error.value)


def test_mcp_oauth_enabled_without_issuer_or_origin_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("MCP_OAUTH_ENABLED", "true")

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert (
        "MCP_OAUTH_ISSUER_URL" in message or "OAUTH_CONSENT_FRONTEND_ORIGIN" in message
    )


@pytest.mark.parametrize(
    "issuer",
    [
        "https://api.example.com",
        "https://api.example.com:8443",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ],
)
def test_mcp_oauth_issuer_url_accepts_valid_origins(
    monkeypatch: pytest.MonkeyPatch,
    issuer: str,
) -> None:
    _enable_valid_oauth(monkeypatch, issuer=issuer)

    settings = load_settings()

    assert settings.mcp_oauth_enabled is True
    assert settings.mcp_oauth_issuer_url == issuer


@pytest.mark.parametrize(
    ("raw_issuer", "sentinel"),
    [
        ("https://SECRET_ISSUER_SENTINEL.example.com/", "SECRET_ISSUER_SENTINEL"),
        ("https://SECRET_ISSUER_SENTINEL.example.com/mcp", "SECRET_ISSUER_SENTINEL"),
        ("https://SECRET_ISSUER_SENTINEL.example.com?a=1", "SECRET_ISSUER_SENTINEL"),
        ("https://SECRET_ISSUER_SENTINEL.example.com#frag", "SECRET_ISSUER_SENTINEL"),
        ("http://SECRET_ISSUER_SENTINEL.example.com", "SECRET_ISSUER_SENTINEL"),
        ("ftp://SECRET_ISSUER_SENTINEL.example.com", "SECRET_ISSUER_SENTINEL"),
        ("javascript:SECRET_ISSUER_SENTINEL", "SECRET_ISSUER_SENTINEL"),
        ("https://", None),
        ("https:///SECRET_ISSUER_SENTINEL", "SECRET_ISSUER_SENTINEL"),
        ("https://user@SECRET_ISSUER_SENTINEL.example.com", "SECRET_ISSUER_SENTINEL"),
        ("https://user:SECRET_PASS@api.example.com", "SECRET_PASS"),
    ],
    ids=[
        "trailing_slash",
        "path",
        "query",
        "fragment",
        "http_non_loopback",
        "ftp_scheme",
        "javascript_scheme",
        "missing_host",
        "missing_host_with_path",
        "userinfo_user",
        "userinfo_password",
    ],
)
def test_mcp_oauth_issuer_url_rejects_invalid_values_without_echoing(
    monkeypatch: pytest.MonkeyPatch,
    raw_issuer: str,
    sentinel: str | None,
) -> None:
    _enable_valid_oauth(monkeypatch, issuer=raw_issuer)

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert "MCP_OAUTH_ISSUER_URL" in message
    assert raw_issuer not in message
    if sentinel is not None:
        assert sentinel not in message
        assert sentinel.lower() not in message.lower()


def test_oauth_consent_frontend_origin_accepts_cors_listed_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_valid_production_env(monkeypatch)
    _enable_valid_oauth(
        monkeypatch,
        issuer="https://api.example.com",
        consent_origin="https://app.example.com",
    )

    settings = load_settings()

    assert settings.oauth_consent_frontend_origin == "https://app.example.com"


def test_oauth_consent_frontend_origin_must_be_in_cors_allowed_origins(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    unlisted = "https://SECRET_UNLISTED_ORIGIN.example.com"
    _enable_valid_oauth(monkeypatch, consent_origin=unlisted)

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert "OAUTH_CONSENT_FRONTEND_ORIGIN" in message
    assert "SECRET_UNLISTED_ORIGIN" not in message
    assert "secret_unlisted_origin" not in message.lower()


@pytest.mark.parametrize(
    ("raw_origin", "sentinel"),
    [
        ("*", None),
        ("ftp://SECRET_ORIGIN_SENTINEL.example.com", "SECRET_ORIGIN_SENTINEL"),
        ("https://SECRET_ORIGIN_SENTINEL.example.com/path", "SECRET_ORIGIN_SENTINEL"),
        ("https://SECRET_ORIGIN_SENTINEL.example.com?a=1", "SECRET_ORIGIN_SENTINEL"),
        ("https://SECRET_ORIGIN_SENTINEL.example.com#frag", "SECRET_ORIGIN_SENTINEL"),
        ("https://user:SECRET_PASS@app.example.com", "SECRET_PASS"),
        ("https://", None),
    ],
    ids=[
        "wildcard",
        "non_http_scheme",
        "path",
        "query",
        "fragment",
        "userinfo",
        "missing_host",
    ],
)
def test_oauth_consent_frontend_origin_rejects_invalid_values_without_echoing(
    monkeypatch: pytest.MonkeyPatch,
    raw_origin: str,
    sentinel: str | None,
) -> None:
    _enable_valid_oauth(monkeypatch, consent_origin=raw_origin)

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert "OAUTH_CONSENT_FRONTEND_ORIGIN" in message
    if raw_origin != "*":
        assert raw_origin not in message
    if sentinel is not None:
        assert sentinel not in message
        assert sentinel.lower() not in message.lower()


@pytest.mark.parametrize(
    "base_path",
    [
        "",
        "/english-learning",
        "/app",
    ],
)
def test_oauth_consent_frontend_base_path_accepts_empty_or_single_segment(
    monkeypatch: pytest.MonkeyPatch,
    base_path: str,
) -> None:
    _enable_valid_oauth(monkeypatch)
    monkeypatch.setenv("OAUTH_CONSENT_FRONTEND_BASE_PATH", base_path)

    settings = load_settings()

    assert settings.oauth_consent_frontend_base_path == base_path


@pytest.mark.parametrize(
    ("raw_base_path", "sentinel"),
    [
        ("SECRET_SEGMENT", "SECRET_SEGMENT"),
        ("/SECRET_SEGMENT/", "SECRET_SEGMENT"),
        ("/SECRET_SEGMENT/nested", "SECRET_SEGMENT"),
        ("/", None),
        ("/SECRET_SEGMENT?a=1", "SECRET_SEGMENT"),
        ("/SECRET_SEGMENT#frag", "SECRET_SEGMENT"),
    ],
    ids=[
        "missing_leading_slash",
        "trailing_slash",
        "multi_segment",
        "root_slash_only",
        "query",
        "fragment",
    ],
)
def test_oauth_consent_frontend_base_path_rejects_invalid_values_without_echoing(
    monkeypatch: pytest.MonkeyPatch,
    raw_base_path: str,
    sentinel: str | None,
) -> None:
    _enable_valid_oauth(monkeypatch)
    monkeypatch.setenv("OAUTH_CONSENT_FRONTEND_BASE_PATH", raw_base_path)

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert "OAUTH_CONSENT_FRONTEND_BASE_PATH" in message
    if sentinel is not None:
        assert sentinel not in message
        assert sentinel.lower() not in message.lower()


@pytest.mark.parametrize(
    ("env_name", "attr_name", "valid_value"),
    [
        ("OAUTH_ACCESS_TTL_SECONDS", "oauth_access_ttl_seconds", 60),
        ("OAUTH_ACCESS_TTL_SECONDS", "oauth_access_ttl_seconds", 3600),
        ("OAUTH_REFRESH_IDLE_TTL_SECONDS", "oauth_refresh_idle_ttl_seconds", 300),
        ("OAUTH_REFRESH_IDLE_TTL_SECONDS", "oauth_refresh_idle_ttl_seconds", 7776000),
        (
            "OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS",
            "oauth_refresh_absolute_ttl_seconds",
            7776000,
        ),
        ("OAUTH_REFRESH_REUSE_GRACE_SECONDS", "oauth_refresh_reuse_grace_seconds", 0),
        ("OAUTH_REFRESH_REUSE_GRACE_SECONDS", "oauth_refresh_reuse_grace_seconds", 60),
        (
            "OAUTH_AUTHORIZATION_REQUEST_TTL_SECONDS",
            "oauth_authorization_request_ttl_seconds",
            60,
        ),
        (
            "OAUTH_AUTHORIZATION_REQUEST_TTL_SECONDS",
            "oauth_authorization_request_ttl_seconds",
            1800,
        ),
        (
            "OAUTH_AUTHORIZATION_CODE_TTL_SECONDS",
            "oauth_authorization_code_ttl_seconds",
            30,
        ),
        (
            "OAUTH_AUTHORIZATION_CODE_TTL_SECONDS",
            "oauth_authorization_code_ttl_seconds",
            300,
        ),
        ("OAUTH_DCR_MAX_CLIENTS", "oauth_dcr_max_clients", 1),
        ("OAUTH_DCR_MAX_CLIENTS", "oauth_dcr_max_clients", 10000),
        ("OAUTH_DCR_REGISTRATIONS_PER_HOUR", "oauth_dcr_registrations_per_hour", 1),
        ("OAUTH_DCR_REGISTRATIONS_PER_HOUR", "oauth_dcr_registrations_per_hour", 1000),
        ("OAUTH_DCR_STALE_CLIENT_DAYS", "oauth_dcr_stale_client_days", 1),
        ("OAUTH_DCR_STALE_CLIENT_DAYS", "oauth_dcr_stale_client_days", 365),
    ],
)
def test_oauth_numeric_bounds_accept_inclusive_endpoints(
    monkeypatch: pytest.MonkeyPatch,
    env_name: str,
    attr_name: str,
    valid_value: int,
) -> None:
    monkeypatch.setenv(env_name, str(valid_value))

    settings = load_settings()

    assert getattr(settings, attr_name) == valid_value


def test_oauth_refresh_absolute_ttl_accepts_lower_bound_when_equal_to_idle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OAUTH_REFRESH_IDLE_TTL_SECONDS", "300")
    monkeypatch.setenv("OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS", "300")

    settings = load_settings()

    assert settings.oauth_refresh_idle_ttl_seconds == 300
    assert settings.oauth_refresh_absolute_ttl_seconds == 300


def test_oauth_refresh_absolute_ttl_rejects_value_below_idle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OAUTH_REFRESH_IDLE_TTL_SECONDS", "600")
    monkeypatch.setenv("OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS", "500")

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert "OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS" in message
    assert "500" not in message


@pytest.mark.parametrize(
    ("env_name", "invalid_value"),
    [
        ("OAUTH_ACCESS_TTL_SECONDS", "59"),
        ("OAUTH_ACCESS_TTL_SECONDS", "3601"),
        ("OAUTH_REFRESH_IDLE_TTL_SECONDS", "299"),
        ("OAUTH_REFRESH_IDLE_TTL_SECONDS", "7776001"),
        ("OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS", "299"),
        ("OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS", "7776001"),
        ("OAUTH_REFRESH_REUSE_GRACE_SECONDS", "-1"),
        ("OAUTH_REFRESH_REUSE_GRACE_SECONDS", "61"),
        ("OAUTH_AUTHORIZATION_REQUEST_TTL_SECONDS", "59"),
        ("OAUTH_AUTHORIZATION_REQUEST_TTL_SECONDS", "1801"),
        ("OAUTH_AUTHORIZATION_CODE_TTL_SECONDS", "29"),
        ("OAUTH_AUTHORIZATION_CODE_TTL_SECONDS", "301"),
        ("OAUTH_DCR_MAX_CLIENTS", "0"),
        ("OAUTH_DCR_MAX_CLIENTS", "10001"),
        ("OAUTH_DCR_REGISTRATIONS_PER_HOUR", "0"),
        ("OAUTH_DCR_REGISTRATIONS_PER_HOUR", "1001"),
        ("OAUTH_DCR_STALE_CLIENT_DAYS", "0"),
        ("OAUTH_DCR_STALE_CLIENT_DAYS", "366"),
    ],
)
def test_oauth_numeric_bounds_reject_out_of_range_values_without_echoing(
    monkeypatch: pytest.MonkeyPatch,
    env_name: str,
    invalid_value: str,
) -> None:
    monkeypatch.setenv(env_name, invalid_value)

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert env_name in message
    assert invalid_value not in message
