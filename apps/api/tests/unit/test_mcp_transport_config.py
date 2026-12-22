import json
from pathlib import Path

import pytest
from mcp.server.lowlevel import Server
from mcp.server.transport_security import TransportSecuritySettings

from app.config import (
    AppEnvironment,
    ConfigurationError,
    Settings,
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


def test_mcp_transport_settings_default_to_none_in_local() -> None:
    settings = load_settings()

    assert settings.app_env is AppEnvironment.LOCAL
    assert settings.mcp_allowed_hosts is None
    assert settings.mcp_allowed_origins is None


def test_mcp_transport_settings_default_to_none_in_production(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _set_valid_production_env(monkeypatch)

    settings = load_settings()

    assert settings.app_env is AppEnvironment.PRODUCTION
    assert settings.mcp_allowed_hosts is None
    assert settings.mcp_allowed_origins is None


@pytest.mark.parametrize(
    ("raw_items", "expected"),
    [
        (["  API.Example.Test  "], ("api.example.test",)),
        (
            ["LocalHost:*", "api.example.test"],
            ("localhost:*", "api.example.test"),
        ),
        (
            ["127.0.0.1", " 192.0.2.10:8443 ", "127.0.0.1:*"],
            ("127.0.0.1", "192.0.2.10:8443", "127.0.0.1:*"),
        ),
        (
            ["[::1]", "[::1]:8000", "[::1]:*", " [2001:DB8::1]:443 "],
            ("[::1]", "[::1]:8000", "[::1]:*", "[2001:db8::1]:443"),
        ),
        (
            ["api.example.test:1", "api.example.test:65535", "API.Example.Test:*"],
            ("api.example.test:1", "api.example.test:65535", "api.example.test:*"),
        ),
    ],
    ids=[
        "whitespace_and_case",
        "localhost_wildcard_and_bare_host",
        "ipv4_variants",
        "bracketed_ipv6_variants",
        "port_bounds_and_wildcard",
    ],
)
def test_mcp_allowed_hosts_valid_parsing_and_normalization(
    monkeypatch: pytest.MonkeyPatch,
    raw_items: list[str],
    expected: tuple[str, ...],
) -> None:
    monkeypatch.setenv("MCP_ALLOWED_HOSTS", json.dumps(raw_items))

    settings = load_settings()

    assert isinstance(settings.mcp_allowed_hosts, tuple)
    assert settings.mcp_allowed_hosts == expected
    assert settings.mcp_allowed_origins is None


@pytest.mark.parametrize(
    ("raw_items", "expected"),
    [
        (["  HTTPS://Client.Example.Test  "], ("https://client.example.test",)),
        (
            ["HTTP://LocalHost:5173", "HTTPS://Client.Example.Test:8443"],
            ("http://localhost:5173", "https://client.example.test:8443"),
        ),
        (
            ["https://client.example.test:1", "https://client.example.test:65535"],
            ("https://client.example.test:1", "https://client.example.test:65535"),
        ),
        (
            ["HTTP://LocalHost:*", "HTTPS://Client.Example.Test:*"],
            ("http://localhost:*", "https://client.example.test:*"),
        ),
        (
            ["http://127.0.0.1", "http://127.0.0.1:8000", "http://127.0.0.1:*"],
            ("http://127.0.0.1", "http://127.0.0.1:8000", "http://127.0.0.1:*"),
        ),
        (
            [
                "http://[::1]",
                "http://[::1]:8000",
                "http://[::1]:*",
                "HTTPS://[2001:DB8::1]:443",
            ],
            (
                "http://[::1]",
                "http://[::1]:8000",
                "http://[::1]:*",
                "https://[2001:db8::1]:443",
            ),
        ),
    ],
    ids=[
        "whitespace_and_case",
        "http_and_https_explicit_ports",
        "port_bounds",
        "wildcard_port_suffix",
        "ipv4_origins",
        "ipv6_origins",
    ],
)
def test_mcp_allowed_origins_valid_parsing_and_normalization(
    monkeypatch: pytest.MonkeyPatch,
    raw_items: list[str],
    expected: tuple[str, ...],
) -> None:
    monkeypatch.setenv("MCP_ALLOWED_ORIGINS", json.dumps(raw_items))

    settings = load_settings()

    assert isinstance(settings.mcp_allowed_origins, tuple)
    assert settings.mcp_allowed_origins == expected
    assert settings.mcp_allowed_hosts is None


@pytest.mark.parametrize(
    ("raw_value", "sentinel"),
    [
        ("not-json-SECRET_HOST_SENTINEL", "SECRET_HOST_SENTINEL"),
        (
            "api.example.test,SECRET_HOST_SENTINEL.example.test",
            "SECRET_HOST_SENTINEL",
        ),
        ("", None),
        ("[]", None),
        ('{"host": "SECRET_HOST_SENTINEL.example.test"}', "SECRET_HOST_SENTINEL"),
        ('[""]', None),
        ('["   "]', None),
        ('["*"]', None),
        ('["*.SECRET_HOST_SENTINEL.test"]', "SECRET_HOST_SENTINEL"),
        ('["api.*.SECRET_HOST_SENTINEL.test"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test:44*"]', "SECRET_HOST_SENTINEL"),
        ('["https://SECRET_HOST_SENTINEL.test"]', "SECRET_HOST_SENTINEL"),
        ('["http://SECRET_HOST_SENTINEL.test"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test/mcp"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test/"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test?a=1"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test#frag"]', "SECRET_HOST_SENTINEL"),
        ('["user@SECRET_HOST_SENTINEL.test"]', "SECRET_HOST_SENTINEL"),
        ('["user:SECRET_PASS@api.example.test"]', "SECRET_PASS"),
        ('["api SECRET_HOST_SENTINEL.test"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test."]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test.:443"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test:0"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test:65536"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test:abc"]', "SECRET_HOST_SENTINEL"),
        ('["SECRET_HOST_SENTINEL.test:"]', "SECRET_HOST_SENTINEL"),
        ('["::1"]', "::1"),
        ('["2001:db8::1"]', "2001:db8::1"),
        (
            '["API.SECRET_HOST_SENTINEL.Test", " api.secret_host_sentinel.test "]',
            "SECRET_HOST_SENTINEL",
        ),
    ],
    ids=[
        "non_json",
        "comma_separated",
        "empty_string",
        "empty_array",
        "json_object",
        "empty_item",
        "blank_item",
        "bare_wildcard",
        "subdomain_wildcard",
        "mid_host_wildcard",
        "partial_port_wildcard",
        "https_scheme",
        "http_scheme",
        "path",
        "trailing_slash",
        "query",
        "fragment",
        "userinfo_user",
        "userinfo_password",
        "internal_space",
        "trailing_dot",
        "trailing_dot_with_port",
        "port_zero",
        "port_above_max",
        "port_non_numeric",
        "empty_port",
        "unbracketed_ipv6_loopback",
        "unbracketed_ipv6",
        "duplicates_after_normalization",
    ],
)
def test_mcp_allowed_hosts_rejects_invalid_values_without_echoing(
    monkeypatch: pytest.MonkeyPatch,
    raw_value: str,
    sentinel: str | None,
) -> None:
    monkeypatch.setenv("MCP_ALLOWED_HOSTS", raw_value)

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert "MCP_ALLOWED_HOSTS" in message
    if raw_value:
        assert raw_value not in message
    if sentinel is not None:
        assert sentinel not in message
        assert sentinel.lower() not in message.lower()


@pytest.mark.parametrize(
    ("raw_value", "sentinel"),
    [
        ("not-json-SECRET_ORIGIN_SENTINEL", "SECRET_ORIGIN_SENTINEL"),
        (
            "https://client.example.test,https://SECRET_ORIGIN_SENTINEL.test",
            "SECRET_ORIGIN_SENTINEL",
        ),
        ("", None),
        ("[]", None),
        ('{"origin": "https://SECRET_ORIGIN_SENTINEL.test"}', "SECRET_ORIGIN_SENTINEL"),
        ('[""]', None),
        ('["   "]', None),
        ('["*"]', None),
        ('["ftp://SECRET_ORIGIN_SENTINEL.test"]', "SECRET_ORIGIN_SENTINEL"),
        ('["SECRET_ORIGIN_SENTINEL.test"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://SECRET_ORIGIN_SENTINEL.test/x"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://SECRET_ORIGIN_SENTINEL.test/"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://SECRET_ORIGIN_SENTINEL.test?a=1"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://SECRET_ORIGIN_SENTINEL.test#frag"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://user@SECRET_ORIGIN_SENTINEL.test"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://user:SECRET_PASS@client.example.test"]', "SECRET_PASS"),
        ('["https://SECRET_ORIGIN_SENTINEL.test:0"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://SECRET_ORIGIN_SENTINEL.test:65536"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://SECRET_ORIGIN_SENTINEL.test:abc"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://SECRET_ORIGIN_SENTINEL.test:"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://*.SECRET_ORIGIN_SENTINEL.test"]', "SECRET_ORIGIN_SENTINEL"),
        ('["https://SECRET_ORIGIN_SENTINEL.test:44*"]', "SECRET_ORIGIN_SENTINEL"),
        (
            '["HTTPS://Client.SECRET_ORIGIN_SENTINEL.Test", " https://client.secret_origin_sentinel.test "]',
            "SECRET_ORIGIN_SENTINEL",
        ),
    ],
    ids=[
        "non_json",
        "comma_separated",
        "empty_string",
        "empty_array",
        "json_object",
        "empty_item",
        "blank_item",
        "bare_wildcard",
        "ftp_scheme",
        "missing_scheme",
        "path",
        "trailing_slash",
        "query",
        "fragment",
        "userinfo_user",
        "userinfo_password",
        "port_zero",
        "port_above_max",
        "port_non_numeric",
        "empty_port",
        "wildcard_host",
        "partial_port_wildcard",
        "duplicates_after_normalization",
    ],
)
def test_mcp_allowed_origins_rejects_invalid_values_without_echoing(
    monkeypatch: pytest.MonkeyPatch,
    raw_value: str,
    sentinel: str | None,
) -> None:
    monkeypatch.setenv("MCP_ALLOWED_ORIGINS", raw_value)

    with pytest.raises(ConfigurationError) as captured_error:
        load_settings()

    message = str(captured_error.value)
    assert "MCP_ALLOWED_ORIGINS" in message
    if raw_value:
        assert raw_value not in message
    if sentinel is not None:
        assert sentinel not in message
        assert sentinel.lower() not in message.lower()


def test_build_mcp_transport_security_returns_none_when_both_unset() -> None:
    from app.assistant.mcp_server import build_mcp_transport_security

    settings = Settings(_env_file=None)

    assert build_mcp_transport_security(settings) is None


def test_build_mcp_transport_security_replaces_only_configured_hosts() -> None:
    from app.assistant.mcp_server import (
        DEFAULT_MCP_ALLOWED_ORIGINS,
        build_mcp_transport_security,
    )

    settings = Settings(_env_file=None, mcp_allowed_hosts=("api.example.test",))

    security = build_mcp_transport_security(settings)

    assert security is not None
    assert security.enable_dns_rebinding_protection is True
    assert security == TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=["api.example.test"],
        allowed_origins=list(DEFAULT_MCP_ALLOWED_ORIGINS),
    )
    assert "localhost:*" not in security.allowed_hosts


def test_build_mcp_transport_security_replaces_only_configured_origins() -> None:
    from app.assistant.mcp_server import (
        DEFAULT_MCP_ALLOWED_HOSTS,
        build_mcp_transport_security,
    )

    settings = Settings(
        _env_file=None, mcp_allowed_origins=("https://client.example.test",)
    )

    security = build_mcp_transport_security(settings)

    assert security is not None
    assert security.enable_dns_rebinding_protection is True
    assert security == TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=list(DEFAULT_MCP_ALLOWED_HOSTS),
        allowed_origins=["https://client.example.test"],
    )
    assert "http://localhost:*" not in security.allowed_origins


def test_build_mcp_transport_security_replaces_both_when_both_configured() -> None:
    from app.assistant.mcp_server import build_mcp_transport_security

    settings = Settings(
        _env_file=None,
        mcp_allowed_hosts=("api.example.test", "api.example.test:*"),
        mcp_allowed_origins=("https://client.example.test",),
    )

    security = build_mcp_transport_security(settings)

    assert security is not None
    assert security.enable_dns_rebinding_protection is True
    assert security == TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=["api.example.test", "api.example.test:*"],
        allowed_origins=["https://client.example.test"],
    )


def test_default_mcp_transport_constants_match_sdk_defaults() -> None:
    from app.assistant.mcp_server import (
        DEFAULT_MCP_ALLOWED_HOSTS,
        DEFAULT_MCP_ALLOWED_ORIGINS,
    )

    server = Server("sdk-default-check")
    server.streamable_http_app(stateless_http=True, json_response=True)
    security_settings = server.session_manager.security_settings

    assert security_settings is not None
    assert security_settings.enable_dns_rebinding_protection is True
    assert isinstance(DEFAULT_MCP_ALLOWED_HOSTS, tuple)
    assert isinstance(DEFAULT_MCP_ALLOWED_ORIGINS, tuple)
    assert list(DEFAULT_MCP_ALLOWED_HOSTS) == security_settings.allowed_hosts
    assert list(DEFAULT_MCP_ALLOWED_ORIGINS) == security_settings.allowed_origins
