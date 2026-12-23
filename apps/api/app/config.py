"""Typed, secret-safe application configuration."""

import re
from enum import StrEnum
from ipaddress import IPv4Address, IPv6Address
from typing import Annotated
from uuid import UUID

from pydantic import (
    Field,
    SecretStr,
    StringConstraints,
    ValidationError,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic_settings.exceptions import SettingsError
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

DEFAULT_DATABASE_URL = (
    "postgresql+psycopg://"
    "english_learning:english_learning@localhost:5432/english_learning"
)
DEFAULT_GOOGLE_OAUTH_CLIENT_ID = "local-development-client-id"
DEFAULT_CORS_ALLOWED_ORIGINS = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
)
SECURE_DATABASE_SSL_MODES = frozenset({"verify-ca", "verify-full"})
_HOSTNAME_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
_OAUTH_BASE_PATH_RE = re.compile(r"^/[A-Za-z0-9._-]+$")
_OAUTH_HTTP_ISSUER_HOSTS = frozenset({"localhost", "127.0.0.1"})
_OAUTH_ORIGIN_RE = re.compile(
    r"https?://(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::[0-9]{1,5})?"
)


def _validate_mcp_port(port_text: str) -> None:
    if (
        not port_text
        or port_text.startswith("0")
        or not port_text.isascii()
        or not port_text.isdigit()
        or not (1 <= int(port_text) <= 65535)
    ):
        raise ValueError("invalid MCP port")


def _validate_mcp_host(candidate: str) -> str:
    host_entry = candidate.strip().lower()
    if (
        not host_entry
        or any(char.isspace() for char in host_entry)
        or any(char in host_entry for char in "/?#@\\")
    ):
        raise ValueError("invalid MCP host")

    wildcard_port = host_entry.endswith(":*")
    target = host_entry[:-2] if wildcard_port else host_entry
    if not target or "*" in target:
        raise ValueError("invalid MCP host")

    if target.startswith("["):
        closing = target.find("]")
        if closing == -1:
            raise ValueError("invalid MCP host")
        address = target[1:closing]
        rest = target[closing + 1 :]
        if "%" in address:
            raise ValueError("invalid MCP host")
        try:
            IPv6Address(address)
        except ValueError:
            raise ValueError("invalid MCP host") from None
        if wildcard_port:
            if rest:
                raise ValueError("invalid MCP host")
        elif rest:
            if not rest.startswith(":"):
                raise ValueError("invalid MCP host")
            _validate_mcp_port(rest[1:])
        return host_entry

    if "[" in target or "]" in target:
        raise ValueError("invalid MCP host")

    if ":" in target:
        if wildcard_port or target.count(":") > 1:
            raise ValueError("invalid MCP host")
        hostname, port_text = target.split(":", 1)
        _validate_mcp_port(port_text)
    else:
        hostname = target

    if not hostname or hostname.startswith(".") or hostname.endswith("."):
        raise ValueError("invalid MCP host")

    try:
        IPv4Address(hostname)
    except ValueError:
        labels = hostname.split(".")
        if (
            len(hostname) > 253
            or all(label.isdigit() for label in labels)
            or not all(_HOSTNAME_LABEL_RE.fullmatch(label) for label in labels)
        ):
            raise ValueError("invalid MCP host") from None

    return host_entry


def _validate_mcp_origin(candidate: str) -> str:
    origin = candidate.strip().lower()
    if not origin or any(char.isspace() for char in origin) or "://" not in origin:
        raise ValueError("invalid MCP origin")

    scheme, authority = origin.split("://", 1)
    if scheme not in {"http", "https"} or not authority:
        raise ValueError("invalid MCP origin")

    normalized_authority = _validate_mcp_host(authority)
    return f"{scheme}://{normalized_authority}"


class AppEnvironment(StrEnum):
    """Supported deployment environments."""

    LOCAL = "local"
    TEST = "test"
    PRODUCTION = "production"


class LogLevel(StrEnum):
    """Supported application logging levels."""

    DEBUG = "DEBUG"
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    CRITICAL = "CRITICAL"


class ConfigurationError(RuntimeError):
    """Safe configuration failure suitable for startup output."""


class Settings(BaseSettings):
    """Validated settings loaded from environment variables and an optional `.env`."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
        validate_default=True,
    )

    app_env: AppEnvironment = AppEnvironment.LOCAL
    log_level: LogLevel = LogLevel.INFO
    database_url: SecretStr = SecretStr(DEFAULT_DATABASE_URL)
    database_connect_timeout_seconds: Annotated[int, Field(gt=0, le=10)] = 2
    google_oauth_client_id: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1)
    ] = DEFAULT_GOOGLE_OAUTH_CLIENT_ID
    google_allowed_emails: str = ""
    # Bounds: access 1m-1h, idle 5m-30d, absolute 5m-90d, reuse grace 0-60s.
    # Sliding idle expiry is always capped by the fixed absolute deadline.
    auth_access_ttl_seconds: Annotated[int, Field(ge=60, le=3600)] = 900
    auth_refresh_idle_ttl_seconds: Annotated[int, Field(ge=300, le=2592000)] = 604800
    auth_refresh_absolute_ttl_seconds: Annotated[int, Field(ge=300, le=7776000)] = (
        2592000
    )
    auth_refresh_reuse_grace_seconds: Annotated[int, Field(ge=0, le=60)] = 10
    guest_export_deck_id: UUID | None = None
    guest_export_audience: str | None = None
    guest_export_subject: (
        Annotated[str, StringConstraints(pattern=r"^[0-9]{1,255}$")] | None
    ) = None
    guest_export_email: (
        Annotated[
            str,
            StringConstraints(
                pattern=r"^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+\.iam\.gserviceaccount\.com$"
            ),
        ]
        | None
    ) = None
    guest_export_query_timeout_ms: Annotated[int, Field(gt=0, le=10000)] = 2000
    release_smoke_audience: str | None = None
    release_smoke_subject: (
        Annotated[str, StringConstraints(pattern=r"^[0-9]{1,255}$")] | None
    ) = None
    release_smoke_email: (
        Annotated[
            str,
            StringConstraints(
                pattern=r"^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+\.iam\.gserviceaccount\.com$"
            ),
        ]
        | None
    ) = None

    @model_validator(mode="after")
    def smoke_configuration(self):
        values = (
            self.release_smoke_audience,
            self.release_smoke_subject,
            self.release_smoke_email,
        )
        if any(value is not None for value in values):
            if not all(values):
                raise ValueError("release smoke requires all identity settings")
            from urllib.parse import urlsplit

            audience = urlsplit(self.release_smoke_audience)
            if (
                audience.scheme != "https"
                or not audience.hostname
                or audience.username
                or audience.password
                or audience.query
                or audience.fragment
                or self.release_smoke_audience
                in {self.google_oauth_client_id, self.guest_export_audience}
            ):
                raise ValueError("release smoke requires a distinct HTTPS audience")
            try:
                _ = audience.port
            except ValueError:
                raise ValueError(
                    "release smoke requires a valid HTTPS audience"
                ) from None
        return self

    @model_validator(mode="after")
    def export_configuration(self):
        values = (
            self.guest_export_deck_id,
            self.guest_export_audience,
            self.guest_export_subject,
            self.guest_export_email,
        )
        if any(value is not None for value in values):
            if not all(values):
                raise ValueError("guest export requires all identity and deck settings")
            from urllib.parse import urlsplit

            audience = urlsplit(self.guest_export_audience)
            if (
                audience.scheme != "https"
                or not audience.hostname
                or audience.username
                or audience.password
                or audience.query
                or audience.fragment
                or self.guest_export_audience == self.google_oauth_client_id
            ):
                raise ValueError("guest export requires a distinct HTTPS audience")
        return self

    vertex_project_id: (
        Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9-]{4,61}[a-z0-9]$")]
        | None
    ) = None
    vertex_location: Annotated[
        str, StringConstraints(pattern=r"^[a-z]+-[a-z]+[0-9]$")
    ] = "us-central1"
    generation_location: (
        Annotated[str, StringConstraints(pattern=r"^(global|[a-z]+-[a-z]+[0-9])$")]
        | None
    ) = None

    @property
    def effective_generation_location(self) -> str:
        """Keep regional embedding settings independent of generation overrides."""
        return self.generation_location or self.vertex_location

    generation_model: (
        Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")]
        | None
    ) = None
    generation_timeout_seconds: Annotated[int, Field(gt=0, le=120)] = 30
    due_dialogue_sync_count: Annotated[int, Field(ge=0, le=3)] = 2
    due_dialogue_budget_seconds: Annotated[float, Field(ge=1, le=15)] = 6
    generation_max_output_tokens: Annotated[int, Field(gt=0, le=32768)] = 8192
    generation_material_max_chars: Annotated[int, Field(gt=0, le=100000)] = 20000
    generation_instruction_max_chars: Annotated[int, Field(gt=0, le=10000)] = 2000
    assistant_max_steps: Annotated[int, Field(ge=1, le=5)] = 3
    assistant_timeout_seconds: Annotated[int, Field(ge=1, le=120)] = 25
    assistant_sse_heartbeat_seconds: Annotated[int, Field(ge=0, le=60)] = 15
    assistant_max_output_tokens: Annotated[int, Field(ge=1, le=8192)] = 2048
    assistant_max_messages: Annotated[int, Field(ge=1, le=100)] = 20
    assistant_max_chars: Annotated[int, Field(ge=1, le=100000)] = 12000
    assistant_max_history_card_refs: Annotated[int, Field(ge=0, le=200)] = 40
    assistant_max_tool_calls: Annotated[int, Field(ge=1, le=10)] = 3
    assistant_tool_limit: Annotated[int, Field(ge=1, le=20)] = 10
    pending_proposal_ttl_seconds: Annotated[int, Field(ge=1, le=2592000)] = 604800
    pending_proposal_max_per_owner: Annotated[int, Field(ge=1, le=10000)] = 50
    search_rate_limit_per_user: Annotated[int, Field(ge=0, le=10000)] = 30
    search_rate_limit_window_seconds: Annotated[int, Field(ge=1, le=86400)] = 60
    mcp_tool_rate_limit_per_user: Annotated[int, Field(ge=0, le=10000)] = 60
    mcp_tool_rate_limit_window_seconds: Annotated[int, Field(ge=1, le=86400)] = 60
    propose_cards_rate_limit_per_user: Annotated[int, Field(ge=0, le=10000)] = 10
    propose_cards_rate_limit_window_seconds: Annotated[int, Field(ge=1, le=86400)] = 60
    query_embedding_cache_ttl_seconds: Annotated[int, Field(ge=1, le=604800)] = 86400
    query_embedding_cache_max_entries: Annotated[int, Field(ge=0, le=100000)] = 1000
    cors_allowed_origins: Annotated[tuple[str, ...], Field(min_length=1)] = (
        DEFAULT_CORS_ALLOWED_ORIGINS
    )
    mcp_allowed_hosts: tuple[str, ...] | None = None
    mcp_allowed_origins: tuple[str, ...] | None = None
    mcp_oauth_enabled: bool = False
    mcp_oauth_issuer_url: str | None = None
    oauth_consent_frontend_origin: str | None = None
    oauth_consent_frontend_base_path: str = ""
    oauth_access_ttl_seconds: Annotated[int, Field(ge=60, le=3600)] = 900
    oauth_refresh_idle_ttl_seconds: Annotated[int, Field(ge=300, le=7776000)] = 2592000
    oauth_refresh_absolute_ttl_seconds: Annotated[int, Field(ge=300, le=7776000)] = (
        7776000
    )
    oauth_refresh_reuse_grace_seconds: Annotated[int, Field(ge=0, le=60)] = 10
    oauth_authorization_request_ttl_seconds: Annotated[int, Field(ge=60, le=1800)] = 600
    oauth_authorization_code_ttl_seconds: Annotated[int, Field(ge=30, le=300)] = 60
    oauth_dcr_max_clients: Annotated[int, Field(ge=1, le=10000)] = 200
    oauth_dcr_registrations_per_hour: Annotated[int, Field(ge=1, le=1000)] = 30
    oauth_dcr_stale_client_days: Annotated[int, Field(ge=1, le=365)] = 30

    @field_validator("google_allowed_emails")
    @classmethod
    def normalize_allowed_emails(cls, value: str) -> str:
        emails = [email.strip().casefold() for email in value.split(",")]
        if value and (
            any(
                not email or "@" not in email or any(char.isspace() for char in email)
                for email in emails
            )
            or len(emails) != len(set(emails))
        ):
            raise ValueError("must contain unique comma-separated email addresses")
        return ",".join(emails) if value else ""

    @field_validator("cors_allowed_origins")
    @classmethod
    def require_explicit_http_origins(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        """Accept only exact HTTP(S) origins without paths or wildcards."""

        from urllib.parse import urlsplit

        normalized: list[str] = []
        for candidate in value:
            origin = candidate.strip().rstrip("/")
            parsed = urlsplit(origin)
            if (
                origin == "*"
                or parsed.scheme not in {"http", "https"}
                or not parsed.netloc
                or parsed.username is not None
                or parsed.password is not None
                or parsed.path
                or parsed.query
                or parsed.fragment
            ):
                raise ValueError("must contain only exact HTTP(S) origins")
            try:
                _ = parsed.port
            except ValueError:
                raise ValueError("must contain only exact HTTP(S) origins") from None
            normalized.append(origin)

        if len(normalized) != len(set(normalized)):
            raise ValueError("must not contain duplicate origins")
        return tuple(normalized)

    @field_validator("mcp_allowed_hosts")
    @classmethod
    def require_valid_mcp_hosts(
        cls, value: tuple[str, ...] | None
    ) -> tuple[str, ...] | None:
        """Accept only non-empty, normalized MCP Host allowlist entries."""
        if value is None:
            return None
        if not value:
            raise ValueError("must not be empty")
        normalized = tuple(_validate_mcp_host(candidate) for candidate in value)
        if len(normalized) != len(set(normalized)):
            raise ValueError("must not contain duplicate hosts")
        return normalized

    @field_validator("mcp_allowed_origins")
    @classmethod
    def require_valid_mcp_origins(
        cls, value: tuple[str, ...] | None
    ) -> tuple[str, ...] | None:
        """Accept only non-empty, normalized MCP Origin allowlist entries."""
        if value is None:
            return None
        if not value:
            raise ValueError("must not be empty")
        normalized = tuple(_validate_mcp_origin(candidate) for candidate in value)
        if len(normalized) != len(set(normalized)):
            raise ValueError("must not contain duplicate origins")
        return normalized

    @field_validator("mcp_oauth_issuer_url")
    @classmethod
    def require_valid_mcp_oauth_issuer_url(cls, value: str | None) -> str | None:
        """Accept only an HTTPS origin (or loopback HTTP) without path/query/fragment."""
        if value is None:
            return None

        from urllib.parse import urlsplit

        origin = value.strip()
        if (
            not origin
            or any(char.isspace() for char in origin)
            or origin.endswith("/")
            or "?" in origin
            or "#" in origin
        ):
            raise ValueError("must be an exact origin without trailing slash")

        parsed = urlsplit(origin)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("must be an exact origin")
        try:
            port = parsed.port
        except ValueError:
            raise ValueError("must be an exact origin") from None
        if (
            _OAUTH_ORIGIN_RE.fullmatch(origin) is None
            or parsed.netloc.endswith(":")
            or port == 0
        ):
            raise ValueError("must be an exact origin")
        if (
            parsed.scheme == "http"
            and parsed.hostname.lower() not in _OAUTH_HTTP_ISSUER_HOSTS
        ):
            raise ValueError("HTTP issuer is only allowed for localhost or 127.0.0.1")
        return origin

    @field_validator("oauth_consent_frontend_origin")
    @classmethod
    def require_valid_oauth_consent_frontend_origin(
        cls, value: str | None
    ) -> str | None:
        """Accept only an exact HTTP(S) origin matching cors_allowed_origins rules."""
        if value is None:
            return None

        from urllib.parse import urlsplit

        origin = value.strip().rstrip("/")
        if "?" in origin or "#" in origin:
            raise ValueError("must be an exact HTTP(S) origin")
        parsed = urlsplit(origin)
        if (
            origin == "*"
            or parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("must be an exact HTTP(S) origin")
        try:
            port = parsed.port
        except ValueError:
            raise ValueError("must be an exact HTTP(S) origin") from None
        if (
            any(char.isspace() for char in origin)
            or _OAUTH_ORIGIN_RE.fullmatch(origin) is None
            or parsed.netloc.endswith(":")
            or port == 0
        ):
            raise ValueError("must be an exact HTTP(S) origin")
        return origin

    @field_validator("oauth_consent_frontend_base_path")
    @classmethod
    def require_valid_oauth_consent_frontend_base_path(cls, value: str) -> str:
        """Accept only an empty string or a single '/segment' without trailing slash."""
        if value == "":
            return ""
        if not _OAUTH_BASE_PATH_RE.fullmatch(value) or value in {"/.", "/.."}:
            raise ValueError("must be empty or a single leading-slash segment")
        return value

    @field_validator("database_url")
    @classmethod
    def require_psycopg_database_url(cls, value: SecretStr) -> SecretStr:
        """Require a valid SQLAlchemy URL that selects the Psycopg driver."""

        try:
            parsed_url = make_url(value.get_secret_value())
        except ArgumentError:
            raise ValueError("must be a valid SQLAlchemy database URL") from None

        if parsed_url.drivername != "postgresql+psycopg":
            raise ValueError("must use the postgresql+psycopg driver")

        return value


def _invalid_environment_names(error: ValidationError) -> list[str]:
    """Extract safe environment-variable names without rejected input values."""

    names = {
        str(detail["loc"][0]).upper()
        for detail in error.errors(
            include_context=False,
            include_input=False,
            include_url=False,
        )
        if detail["loc"]
    }
    return sorted(names)


def load_settings() -> Settings:
    """Load validated application settings through a sanitized failure boundary.

    Returns:
        Frozen settings safe to share for the application lifespan.

    Raises:
        ConfigurationError: If a source or value is invalid, or production uses
            the disposable local database URL.
    """

    try:
        settings = Settings()
    except ValidationError as error:
        names = _invalid_environment_names(error)
        fields = ", ".join(names) if names else "unknown setting"
        raise ConfigurationError(
            f"Invalid configuration for {fields}; check its type and allowed value."
        ) from None
    except SettingsError:
        raise ConfigurationError("Invalid application configuration source.") from None

    if (
        settings.app_env is AppEnvironment.PRODUCTION
        and settings.database_url.get_secret_value() == DEFAULT_DATABASE_URL
    ):
        raise ConfigurationError(
            "Invalid configuration for DATABASE_URL; production requires an explicit value."
        )

    if settings.app_env is AppEnvironment.PRODUCTION:
        database_url = make_url(settings.database_url.get_secret_value())
        sslmode = database_url.query.get("sslmode")
        channel_binding = database_url.query.get("channel_binding")
        secure_transport = sslmode in SECURE_DATABASE_SSL_MODES or (
            sslmode == "require" and channel_binding == "require"
        )
        if not secure_transport:
            raise ConfigurationError(
                "Invalid configuration for DATABASE_URL; production requires "
                "verified TLS or required TLS channel binding."
            )

    if (
        settings.app_env is AppEnvironment.PRODUCTION
        and settings.google_oauth_client_id == DEFAULT_GOOGLE_OAUTH_CLIENT_ID
    ):
        raise ConfigurationError(
            "Invalid configuration for GOOGLE_OAUTH_CLIENT_ID; production requires an explicit value."
        )

    if (
        settings.app_env is AppEnvironment.PRODUCTION
        and not settings.google_allowed_emails
    ):
        raise ConfigurationError(
            "Invalid configuration for GOOGLE_ALLOWED_EMAILS; production requires an explicit allowlist."
        )

    if (
        settings.app_env is AppEnvironment.PRODUCTION
        and settings.cors_allowed_origins == DEFAULT_CORS_ALLOWED_ORIGINS
    ):
        raise ConfigurationError(
            "Invalid configuration for CORS_ALLOWED_ORIGINS; production requires an explicit value."
        )

    if settings.mcp_oauth_enabled and settings.mcp_oauth_issuer_url is None:
        raise ConfigurationError(
            "Invalid configuration for MCP_OAUTH_ISSUER_URL; required when MCP_OAUTH_ENABLED is true."
        )

    if settings.mcp_oauth_enabled and settings.oauth_consent_frontend_origin is None:
        raise ConfigurationError(
            "Invalid configuration for OAUTH_CONSENT_FRONTEND_ORIGIN; required when MCP_OAUTH_ENABLED is true."
        )

    if (
        settings.oauth_consent_frontend_origin is not None
        and settings.oauth_consent_frontend_origin not in settings.cors_allowed_origins
    ):
        raise ConfigurationError(
            "Invalid configuration for OAUTH_CONSENT_FRONTEND_ORIGIN; must be listed in CORS_ALLOWED_ORIGINS."
        )

    if (
        settings.oauth_refresh_absolute_ttl_seconds
        < settings.oauth_refresh_idle_ttl_seconds
    ):
        raise ConfigurationError(
            "Invalid configuration for OAUTH_REFRESH_ABSOLUTE_TTL_SECONDS; "
            "must be greater than or equal to OAUTH_REFRESH_IDLE_TTL_SECONDS."
        )

    return settings
