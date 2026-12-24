"""OAuth 2.1 authorization server endpoints and MCP bearer token verification."""

import hmac
import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Annotated, Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.auth import (
    AuthenticatedUser,
    CurrentUserDependency,
    DatabaseSession,
    _account_not_allowed,
    _allowed,
    _credentials,
    _invalid_credentials,
    auth_clock,
    current_user,
)
from app.config import Settings
from app.errors import ApiError
from app.oauth_core import (
    ACCESS_TOKEN_PREFIX,
    AUTH_CODE_PREFIX,
    DEFAULT_SCOPES,
    REFRESH_TOKEN_PREFIX,
    generate_oauth_token,
    hash_oauth_token,
    is_loopback_redirect_uri,
    is_valid_code_challenge,
    matches_registered_redirect_uri,
    narrow_scopes,
    parse_scopes,
    validate_dcr_request,
    verify_pkce_s256,
)

router = APIRouter(include_in_schema=False)

_MAX_STATE_LENGTH = 1024
# Fixed signed 64-bit advisory lock key serializing DCR cleanup and cap checks.
_DCR_ADVISORY_LOCK_KEY = 0x454C_4F41_5554_4801


@dataclass(frozen=True)
class McpPrincipal:
    """Verified MCP caller identity and granted OAuth scopes."""

    user: AuthenticatedUser
    scopes: frozenset[str]


class AuthorizeRequestDetails(BaseModel):
    """Non-sensitive details displayed on the frontend OAuth consent page."""

    client_name: str | None
    redirect_host: str
    redirect_is_loopback: bool
    scopes: list[str]
    expires_at: AwareDatetime


class AuthorizeDecisionRequest(BaseModel):
    """User consent decision submitted from the frontend consent page."""

    model_config = ConfigDict(extra="forbid")

    decision: Literal["approve", "deny"]


class AuthorizeDecisionResponse(BaseModel):
    """Server-constructed redirect URL for the OAuth client callback."""

    redirect_url: str


class OAuthGrantItem(BaseModel):
    """Non-sensitive OAuth grant summary for the connected clients page."""

    id: UUID
    client_id: UUID
    client_name: str | None
    scopes: list[str]
    created_at: AwareDatetime
    last_refreshed_at: AwareDatetime
    idle_expires_at: AwareDatetime
    absolute_expires_at: AwareDatetime
    status: Literal["active", "expired"]


class OAuthGrantListResponse(BaseModel):
    """Owner-scoped list of active and expired OAuth grants."""

    grants: list[OAuthGrantItem]


def _require_oauth_enabled(request: Request) -> Settings:
    settings = request.app.state.settings
    if (
        not settings.mcp_oauth_enabled
        or not settings.mcp_oauth_issuer_url
        or not settings.oauth_consent_frontend_origin
    ):
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="endpoint_not_found",
            message="The requested endpoint was not found.",
        )
    return settings


OAuthSettingsDependency = Annotated[Settings, Depends(_require_oauth_enabled)]


def _oauth_error_response(
    status_code: int,
    error: str,
    description: str,
    *,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    response_headers = {"Cache-Control": "no-store"}
    if headers:
        response_headers.update(headers)
    return JSONResponse(
        status_code=status_code,
        content={"error": error, "error_description": description},
        headers=response_headers,
    )


def _authorize_request_not_found() -> ApiError:
    return ApiError(
        status_code=status.HTTP_404_NOT_FOUND,
        code="authorize_request_not_found",
        message="The authorization request was not found or has expired.",
        headers={"Cache-Control": "no-store"},
    )


def _oauth_grant_not_found() -> ApiError:
    return ApiError(
        status_code=status.HTTP_404_NOT_FOUND,
        code="oauth_grant_not_found",
        message="The connected client grant was not found.",
        headers={"Cache-Control": "no-store"},
    )


def _redirect_with_params(base_uri: str, params: Mapping[str, str]) -> str:
    parts = urlsplit(base_uri)
    existing = parse_qsl(parts.query, keep_blank_values=True)
    existing.extend(params.items())
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(existing), ""))


def _error_redirect(
    redirect_uri: str, error: str, state: str | None
) -> RedirectResponse:
    params: dict[str, str] = {"error": error}
    if state is not None and len(state) <= _MAX_STATE_LENGTH:
        params["state"] = state
    return RedirectResponse(
        url=_redirect_with_params(redirect_uri, params),
        status_code=status.HTTP_302_FOUND,
        headers={"Cache-Control": "no-store"},
    )


def _parse_client_id(raw: str | None) -> UUID | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def _form_str(form: Mapping[str, object], key: str) -> str | None:
    value = form.get(key)
    return value if isinstance(value, str) and value != "" else None


def _opportunistic_cleanup(session: Session, settings: Settings, now: datetime) -> None:
    # Delete expired codes before expired requests because codes reference
    # requests with ON DELETE RESTRICT.
    session.execute(
        text("DELETE FROM oauth_authorization_codes WHERE expires_at <= :now"),
        {"now": now},
    )
    session.execute(
        text(
            """
            DELETE FROM oauth_authorization_requests r
            WHERE r.expires_at <= :now
              AND NOT EXISTS (
                SELECT 1 FROM oauth_authorization_codes c
                WHERE c.request_id_hash = r.request_id_hash
              )
            """
        ),
        {"now": now},
    )
    session.execute(
        text("DELETE FROM oauth_access_tokens WHERE expires_at <= :now"),
        {"now": now},
    )
    stale_cutoff = now - timedelta(days=settings.oauth_dcr_stale_client_days)
    session.execute(
        text(
            """
            DELETE FROM oauth_clients c
            WHERE c.created_at < :stale_cutoff
              AND NOT EXISTS (
                SELECT 1 FROM oauth_grants g WHERE g.client_id = c.client_id
              )
              AND NOT EXISTS (
                SELECT 1 FROM oauth_authorization_codes ac
                WHERE ac.client_id = c.client_id
              )
              AND NOT EXISTS (
                SELECT 1 FROM oauth_authorization_requests ar
                WHERE ar.client_id = c.client_id
                  AND ar.expires_at > :now
              )
            """
        ),
        {"stale_cutoff": stale_cutoff, "now": now},
    )


def _revoke_grant(session: Session, grant_id: UUID, reason: str, now: datetime) -> None:
    session.execute(
        text(
            """
            UPDATE oauth_grants
            SET revoked_at = :now, revoked_reason = :reason
            WHERE id = :grant_id AND revoked_at IS NULL
            """
        ),
        {"grant_id": grant_id, "now": now, "reason": reason},
    )
    session.execute(
        text("DELETE FROM oauth_access_tokens WHERE grant_id = :grant_id"),
        {"grant_id": grant_id},
    )


def _revoke_all_user_grants(
    session: Session, user_id: int, reason: str, now: datetime
) -> None:
    session.execute(
        text(
            """
            UPDATE oauth_grants
            SET revoked_at = :now, revoked_reason = :reason
            WHERE user_id = :user_id AND revoked_at IS NULL
            """
        ),
        {"user_id": user_id, "now": now, "reason": reason},
    )
    session.execute(
        text(
            """
            DELETE FROM oauth_access_tokens a
            USING oauth_grants g
            WHERE a.grant_id = g.id AND g.user_id = :user_id
            """
        ),
        {"user_id": user_id},
    )


def _authenticate_client(
    session: Session,
    client_id_raw: str | None,
    client_secret_raw: str | None,
):
    client_id = _parse_client_id(client_id_raw)
    if client_id is None:
        return None
    client = (
        session.execute(
            text(
                """
                SELECT client_id, token_endpoint_auth_method, client_secret_hash
                FROM oauth_clients
                WHERE client_id = :client_id
                """
            ),
            {"client_id": client_id},
        )
        .mappings()
        .one_or_none()
    )
    if client is None:
        return None
    if client.token_endpoint_auth_method == "client_secret_post":
        if not client_secret_raw or client.client_secret_hash is None:
            return None
        candidate_hash = hash_oauth_token(client_secret_raw)
        if not hmac.compare_digest(candidate_hash, bytes(client.client_secret_hash)):
            return None
    return client


def _issue_grant_tokens(
    session: Session,
    settings: Settings,
    grant_id: UUID,
    scopes: str,
    now: datetime,
) -> JSONResponse:
    access_token = generate_oauth_token(ACCESS_TOKEN_PREFIX)
    refresh_token = generate_oauth_token(REFRESH_TOKEN_PREFIX)
    access_expires_at = now + timedelta(seconds=settings.oauth_access_ttl_seconds)

    session.execute(
        text(
            """
            INSERT INTO oauth_access_tokens (token_hash, grant_id, expires_at)
            VALUES (:hash, :grant_id, :expires_at)
            """
        ),
        {
            "hash": hash_oauth_token(access_token),
            "grant_id": grant_id,
            "expires_at": access_expires_at,
        },
    )
    session.execute(
        text(
            """
            INSERT INTO oauth_refresh_tokens (token_hash, grant_id, issued_at)
            VALUES (:hash, :grant_id, :now)
            """
        ),
        {
            "hash": hash_oauth_token(refresh_token),
            "grant_id": grant_id,
            "now": now,
        },
    )
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={
            "access_token": access_token,
            "token_type": "Bearer",
            "expires_in": settings.oauth_access_ttl_seconds,
            "refresh_token": refresh_token,
            "scope": scopes,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/oauth/register")
async def register_client(
    request: Request,
    settings: OAuthSettingsDependency,
    session: DatabaseSession,
) -> JSONResponse:
    try:
        payload = await request.json()
    except (ValueError, UnicodeDecodeError):
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_client_metadata",
            "Request body must be valid JSON.",
        )

    try:
        metadata = validate_dcr_request(payload)
    except (TypeError, ValueError):
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_client_metadata",
            "Client registration metadata is invalid.",
        )

    session.execute(
        text("SELECT pg_advisory_xact_lock(:key)"),
        {"key": _DCR_ADVISORY_LOCK_KEY},
    )
    now = auth_clock()
    _opportunistic_cleanup(session, settings, now)

    hour_ago = now - timedelta(hours=1)
    hourly_count = session.execute(
        text("SELECT count(*) FROM oauth_clients WHERE created_at >= :hour_ago"),
        {"hour_ago": hour_ago},
    ).scalar_one()
    if hourly_count >= settings.oauth_dcr_registrations_per_hour:
        return _oauth_error_response(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "too_many_requests",
            "Client registration rate limit exceeded.",
        )

    total_count = session.execute(
        text("SELECT count(*) FROM oauth_clients")
    ).scalar_one()
    if total_count >= settings.oauth_dcr_max_clients:
        return _oauth_error_response(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "too_many_requests",
            "Maximum number of registered clients reached.",
        )

    client_id = uuid4()
    client_secret: str | None = None
    client_secret_hash: bytes | None = None
    if metadata.token_endpoint_auth_method == "client_secret_post":
        client_secret = generate_oauth_token("")
        client_secret_hash = hash_oauth_token(client_secret)

    session.execute(
        text(
            """
            INSERT INTO oauth_clients (
                client_id,
                client_name,
                redirect_uris,
                token_endpoint_auth_method,
                client_secret_hash,
                created_at
            )
            VALUES (
                :client_id,
                :client_name,
                CAST(:redirect_uris AS jsonb),
                :auth_method,
                :secret_hash,
                :created_at
            )
            """
        ),
        {
            "client_id": client_id,
            "client_name": metadata.client_name,
            "redirect_uris": json.dumps(list(metadata.redirect_uris)),
            "auth_method": metadata.token_endpoint_auth_method,
            "secret_hash": client_secret_hash,
            "created_at": now,
        },
    )

    body: dict[str, object] = {
        "client_id": str(client_id),
        "redirect_uris": list(metadata.redirect_uris),
        "token_endpoint_auth_method": metadata.token_endpoint_auth_method,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
    }
    if metadata.client_name is not None:
        body["client_name"] = metadata.client_name
    if client_secret is not None:
        body["client_secret"] = client_secret
        body["client_secret_expires_at"] = 0

    return JSONResponse(
        status_code=status.HTTP_201_CREATED,
        content=body,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/oauth/authorize")
def authorize(
    settings: OAuthSettingsDependency,
    session: DatabaseSession,
    client_id: str | None = None,
    redirect_uri: str | None = None,
    response_type: str | None = None,
    code_challenge: str | None = None,
    code_challenge_method: str | None = None,
    resource: str | None = None,
    scope: str | None = None,
    state: str | None = None,
) -> Response:
    parsed_client_id = _parse_client_id(client_id)
    if parsed_client_id is None or not redirect_uri:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_request",
            "Unknown client or invalid redirect_uri.",
        )

    client = (
        session.execute(
            text(
                """
                SELECT client_id, redirect_uris
                FROM oauth_clients
                WHERE client_id = :client_id
                """
            ),
            {"client_id": parsed_client_id},
        )
        .mappings()
        .one_or_none()
    )
    if client is None or not matches_registered_redirect_uri(
        redirect_uri, client.redirect_uris
    ):
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_request",
            "Unknown client or invalid redirect_uri.",
        )

    # Redirect URI is now verified against the registered client; errors below
    # redirect back to the client.
    if state is not None and len(state) > _MAX_STATE_LENGTH:
        return _error_redirect(redirect_uri, "invalid_request", None)

    if response_type != "code":
        return _error_redirect(redirect_uri, "unsupported_response_type", state)

    if (
        code_challenge_method != "S256"
        or not code_challenge
        or not is_valid_code_challenge(code_challenge)
    ):
        return _error_redirect(redirect_uri, "invalid_request", state)

    expected_resource = f"{settings.mcp_oauth_issuer_url}/mcp"
    if resource != expected_resource:
        return _error_redirect(redirect_uri, "invalid_target", state)

    try:
        parsed_scopes = parse_scopes(scope)
    except ValueError:
        return _error_redirect(redirect_uri, "invalid_scope", state)

    now = auth_clock()
    request_id = generate_oauth_token("")
    expires_at = now + timedelta(
        seconds=settings.oauth_authorization_request_ttl_seconds
    )

    session.execute(
        text(
            """
            INSERT INTO oauth_authorization_requests (
                request_id_hash,
                client_id,
                redirect_uri,
                state,
                code_challenge,
                resource,
                scopes,
                status,
                created_at,
                expires_at
            )
            VALUES (
                :request_id_hash,
                :client_id,
                :redirect_uri,
                :state,
                :code_challenge,
                :resource,
                :scopes,
                'pending',
                :created_at,
                :expires_at
            )
            """
        ),
        {
            "request_id_hash": hash_oauth_token(request_id),
            "client_id": client.client_id,
            "redirect_uri": redirect_uri,
            "state": state,
            "code_challenge": code_challenge,
            "resource": expected_resource,
            "scopes": " ".join(parsed_scopes),
            "created_at": now,
            "expires_at": expires_at,
        },
    )

    consent_url = (
        f"{settings.oauth_consent_frontend_origin}"
        f"{settings.oauth_consent_frontend_base_path}/oauth/authorize"
        f"?{urlencode({'request_id': request_id})}"
    )
    return RedirectResponse(
        url=consent_url,
        status_code=status.HTTP_302_FOUND,
        headers={
            "Referrer-Policy": "no-referrer",
            "Cache-Control": "no-store",
        },
    )


@router.get(
    "/v1/oauth/authorize-requests/{request_id}",
    response_model=AuthorizeRequestDetails,
)
def get_authorize_request(
    request_id: str,
    response: Response,
    _settings: OAuthSettingsDependency,
    _user: CurrentUserDependency,
    session: DatabaseSession,
) -> AuthorizeRequestDetails:
    response.headers["Cache-Control"] = "no-store"
    row = (
        session.execute(
            text(
                """
                SELECT r.redirect_uri, r.scopes, r.status, r.expires_at, c.client_name
                FROM oauth_authorization_requests r
                JOIN oauth_clients c ON c.client_id = r.client_id
                WHERE r.request_id_hash = :hash
                """
            ),
            {"hash": hash_oauth_token(request_id)},
        )
        .mappings()
        .one_or_none()
    )
    now = auth_clock()
    if row is None or row.status != "pending" or row.expires_at <= now:
        raise _authorize_request_not_found()

    return AuthorizeRequestDetails(
        client_name=row.client_name,
        redirect_host=urlsplit(row.redirect_uri).hostname or "",
        redirect_is_loopback=is_loopback_redirect_uri(row.redirect_uri),
        scopes=row.scopes.split(),
        expires_at=row.expires_at,
    )


@router.post(
    "/v1/oauth/authorize-requests/{request_id}/decision",
    response_model=AuthorizeDecisionResponse,
)
def decide_authorize_request(
    request_id: str,
    payload: AuthorizeDecisionRequest,
    response: Response,
    settings: OAuthSettingsDependency,
    user: CurrentUserDependency,
    session: DatabaseSession,
) -> AuthorizeDecisionResponse:
    response.headers["Cache-Control"] = "no-store"
    req_hash = hash_oauth_token(request_id)
    row = (
        session.execute(
            text(
                """
                SELECT *
                FROM oauth_authorization_requests
                WHERE request_id_hash = :hash
                FOR UPDATE
                """
            ),
            {"hash": req_hash},
        )
        .mappings()
        .one_or_none()
    )
    now = auth_clock()
    if row is None or row.status != "pending" or row.expires_at <= now:
        raise _authorize_request_not_found()

    if payload.decision == "deny":
        session.execute(
            text(
                """
                UPDATE oauth_authorization_requests
                SET status = 'denied', user_id = :user_id, decided_at = :now
                WHERE request_id_hash = :hash
                """
            ),
            {"hash": req_hash, "user_id": user.id, "now": now},
        )
        params: dict[str, str] = {"error": "access_denied"}
        if row.state is not None:
            params["state"] = row.state
        return AuthorizeDecisionResponse(
            redirect_url=_redirect_with_params(row.redirect_uri, params)
        )

    session.execute(
        text(
            """
            UPDATE oauth_authorization_requests
            SET status = 'approved', user_id = :user_id, decided_at = :now
            WHERE request_id_hash = :hash
            """
        ),
        {"hash": req_hash, "user_id": user.id, "now": now},
    )
    code = generate_oauth_token(AUTH_CODE_PREFIX)
    code_expires_at = now + timedelta(
        seconds=settings.oauth_authorization_code_ttl_seconds
    )
    session.execute(
        text(
            """
            INSERT INTO oauth_authorization_codes (
                code_hash,
                request_id_hash,
                client_id,
                user_id,
                redirect_uri,
                code_challenge,
                resource,
                scopes,
                expires_at
            )
            VALUES (
                :code_hash,
                :request_id_hash,
                :client_id,
                :user_id,
                :redirect_uri,
                :code_challenge,
                :resource,
                :scopes,
                :expires_at
            )
            """
        ),
        {
            "code_hash": hash_oauth_token(code),
            "request_id_hash": row.request_id_hash,
            "client_id": row.client_id,
            "user_id": user.id,
            "redirect_uri": row.redirect_uri,
            "code_challenge": row.code_challenge,
            "resource": row.resource,
            "scopes": row.scopes,
            "expires_at": code_expires_at,
        },
    )
    params = {"code": code}
    if row.state is not None:
        params["state"] = row.state
    return AuthorizeDecisionResponse(
        redirect_url=_redirect_with_params(row.redirect_uri, params)
    )


@router.get(
    "/v1/oauth/grants",
    response_model=OAuthGrantListResponse,
)
def list_oauth_grants(
    response: Response,
    _settings: OAuthSettingsDependency,
    user: CurrentUserDependency,
    session: DatabaseSession,
) -> OAuthGrantListResponse:
    response.headers["Cache-Control"] = "no-store"
    rows = (
        session.execute(
            text(
                """
                SELECT
                    g.id,
                    g.client_id,
                    c.client_name,
                    g.scopes,
                    g.created_at,
                    g.last_refreshed_at,
                    g.idle_expires_at,
                    g.absolute_expires_at
                FROM oauth_grants g
                JOIN oauth_clients c ON c.client_id = g.client_id
                WHERE g.user_id = :user_id
                  AND g.revoked_at IS NULL
                ORDER BY g.created_at DESC
                """
            ),
            {"user_id": user.id},
        )
        .mappings()
        .all()
    )
    now = auth_clock()
    grants = [
        OAuthGrantItem(
            id=row.id,
            client_id=row.client_id,
            client_name=row.client_name,
            scopes=row.scopes.split(),
            created_at=row.created_at,
            last_refreshed_at=row.last_refreshed_at,
            idle_expires_at=row.idle_expires_at,
            absolute_expires_at=row.absolute_expires_at,
            status=(
                "active"
                if row.idle_expires_at > now and row.absolute_expires_at > now
                else "expired"
            ),
        )
        for row in rows
    ]
    return OAuthGrantListResponse(grants=grants)


@router.post(
    "/v1/oauth/grants/{grant_id}/revoke",
    status_code=status.HTTP_204_NO_CONTENT,
)
def revoke_oauth_grant(
    grant_id: str,
    _settings: OAuthSettingsDependency,
    user: CurrentUserDependency,
    session: DatabaseSession,
) -> Response:
    parsed_grant_id = _parse_client_id(grant_id)
    if parsed_grant_id is None:
        raise _oauth_grant_not_found()

    row = (
        session.execute(
            text(
                """
                SELECT id, revoked_at
                FROM oauth_grants
                WHERE id = :grant_id AND user_id = :user_id
                FOR UPDATE
                """
            ),
            {"grant_id": parsed_grant_id, "user_id": user.id},
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise _oauth_grant_not_found()

    _revoke_grant(session, row.id, "user", auth_clock())
    return Response(
        status_code=status.HTTP_204_NO_CONTENT,
        headers={"Cache-Control": "no-store"},
    )


def _exchange_authorization_code(
    request: Request,
    settings: Settings,
    session: Session,
    client,
    form: Mapping[str, object],
) -> JSONResponse:
    code = _form_str(form, "code")
    redirect_uri = _form_str(form, "redirect_uri")
    code_verifier = _form_str(form, "code_verifier")
    resource = _form_str(form, "resource")

    if not code or not redirect_uri or not code_verifier:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_request",
            "Missing required parameters.",
        )

    code_hash = hash_oauth_token(code)
    code_row = (
        session.execute(
            text(
                """
                SELECT c.*, u.normalized_email
                FROM oauth_authorization_codes c
                JOIN users u ON u.id = c.user_id
                WHERE c.code_hash = :hash
                FOR UPDATE OF c
                """
            ),
            {"hash": code_hash},
        )
        .mappings()
        .one_or_none()
    )
    if code_row is None:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Invalid authorization code.",
        )

    now = auth_clock()

    if code_row.used_at is not None:
        if code_row.grant_id is not None:
            _revoke_grant(session, code_row.grant_id, "code_reuse", now)
            session.commit()
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Authorization code has already been used.",
        )

    if code_row.expires_at <= now:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Authorization code has expired.",
        )

    if code_row.client_id != client.client_id:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Authorization code does not belong to this client.",
        )

    if code_row.redirect_uri != redirect_uri:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Redirect URI mismatch.",
        )

    if resource is not None and resource != code_row.resource:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_target",
            "Resource mismatch.",
        )

    if not verify_pkce_s256(code_verifier, code_row.code_challenge):
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Invalid PKCE code_verifier.",
        )

    if not _allowed(request, code_row.normalized_email):
        _revoke_all_user_grants(session, code_row.user_id, "allowlist", now)
        session.commit()
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Account is not allowed.",
        )

    grant_id = uuid4()
    absolute_expires_at = now + timedelta(
        seconds=settings.oauth_refresh_absolute_ttl_seconds
    )
    idle_expires_at = min(
        absolute_expires_at,
        now + timedelta(seconds=settings.oauth_refresh_idle_ttl_seconds),
    )

    session.execute(
        text(
            """
            INSERT INTO oauth_grants (
                id,
                user_id,
                client_id,
                resource,
                scopes,
                created_at,
                last_refreshed_at,
                idle_expires_at,
                absolute_expires_at
            )
            VALUES (
                :id,
                :user_id,
                :client_id,
                :resource,
                :scopes,
                :now,
                :now,
                :idle_expires_at,
                :absolute_expires_at
            )
            """
        ),
        {
            "id": grant_id,
            "user_id": code_row.user_id,
            "client_id": client.client_id,
            "resource": code_row.resource,
            "scopes": code_row.scopes,
            "now": now,
            "idle_expires_at": idle_expires_at,
            "absolute_expires_at": absolute_expires_at,
        },
    )
    session.execute(
        text(
            """
            UPDATE oauth_authorization_codes
            SET used_at = :now, grant_id = :grant_id
            WHERE code_hash = :hash
            """
        ),
        {"now": now, "grant_id": grant_id, "hash": code_hash},
    )
    session.execute(
        text("UPDATE oauth_clients SET last_used_at = :now WHERE client_id = :cid"),
        {"now": now, "cid": client.client_id},
    )
    return _issue_grant_tokens(session, settings, grant_id, code_row.scopes, now)


def _exchange_refresh_token(
    request: Request,
    settings: Settings,
    session: Session,
    client,
    form: Mapping[str, object],
) -> JSONResponse:
    refresh_token = _form_str(form, "refresh_token")
    requested_scope = _form_str(form, "scope")
    resource = _form_str(form, "resource")

    if not refresh_token or not refresh_token.startswith(REFRESH_TOKEN_PREFIX):
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Invalid refresh token.",
        )

    token_digest = hash_oauth_token(refresh_token)
    grant_id = session.execute(
        text("SELECT grant_id FROM oauth_refresh_tokens WHERE token_hash = :hash"),
        {"hash": token_digest},
    ).scalar_one_or_none()
    if grant_id is None:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Invalid refresh token.",
        )

    grant = (
        session.execute(
            text(
                """
                SELECT g.*, u.normalized_email
                FROM oauth_grants g
                JOIN users u ON u.id = g.user_id
                WHERE g.id = :grant_id
                FOR UPDATE OF g
                """
            ),
            {"grant_id": grant_id},
        )
        .mappings()
        .one_or_none()
    )
    if grant is None or grant.client_id != client.client_id:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Invalid refresh token.",
        )

    now = auth_clock()

    if not _allowed(request, grant.normalized_email):
        _revoke_all_user_grants(session, grant.user_id, "allowlist", now)
        session.commit()
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Account is not allowed.",
        )

    if (
        grant.revoked_at is not None
        or grant.idle_expires_at <= now
        or grant.absolute_expires_at <= now
    ):
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Grant is no longer valid.",
        )

    if resource is not None and resource != grant.resource:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_target",
            "Resource mismatch.",
        )

    rotated_at = session.execute(
        text("SELECT rotated_at FROM oauth_refresh_tokens WHERE token_hash = :hash"),
        {"hash": token_digest},
    ).scalar_one()
    if rotated_at is not None:
        if (
            now - rotated_at
        ).total_seconds() <= settings.oauth_refresh_reuse_grace_seconds:
            return _oauth_error_response(
                status.HTTP_400_BAD_REQUEST,
                "invalid_grant",
                "Refresh token has already been rotated.",
            )
        _revoke_grant(session, grant.id, "reuse", now)
        session.commit()
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_grant",
            "Refresh token reuse detected.",
        )

    try:
        next_scopes = narrow_scopes(grant.scopes.split(), requested_scope)
    except ValueError:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_scope",
            "Requested scope is invalid or exceeds granted scope.",
        )
    next_scopes_str = " ".join(next_scopes)

    session.execute(
        text(
            "UPDATE oauth_refresh_tokens SET rotated_at = :now WHERE token_hash = :hash"
        ),
        {"now": now, "hash": token_digest},
    )
    new_idle = min(
        grant.absolute_expires_at,
        now + timedelta(seconds=settings.oauth_refresh_idle_ttl_seconds),
    )
    session.execute(
        text(
            """
            UPDATE oauth_grants
            SET scopes = :scopes, last_refreshed_at = :now, idle_expires_at = :idle
            WHERE id = :grant_id
            """
        ),
        {
            "scopes": next_scopes_str,
            "now": now,
            "idle": new_idle,
            "grant_id": grant.id,
        },
    )
    session.execute(
        text("UPDATE oauth_clients SET last_used_at = :now WHERE client_id = :cid"),
        {"now": now, "cid": client.client_id},
    )
    return _issue_grant_tokens(session, settings, grant.id, next_scopes_str, now)


@router.post("/oauth/token")
async def token_endpoint(
    request: Request,
    settings: OAuthSettingsDependency,
    session: DatabaseSession,
) -> JSONResponse:
    form = await request.form()
    grant_type = _form_str(form, "grant_type")
    if grant_type not in {"authorization_code", "refresh_token"}:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "unsupported_grant_type",
            "Unsupported grant_type.",
        )

    client = _authenticate_client(
        session,
        _form_str(form, "client_id"),
        _form_str(form, "client_secret"),
    )
    if client is None:
        return _oauth_error_response(
            status.HTTP_401_UNAUTHORIZED,
            "invalid_client",
            "Client authentication failed.",
        )

    cleanup_now = auth_clock()
    _opportunistic_cleanup(session, settings, cleanup_now)

    if grant_type == "authorization_code":
        return _exchange_authorization_code(request, settings, session, client, form)
    return _exchange_refresh_token(request, settings, session, client, form)


@router.post("/oauth/revoke")
async def revoke_endpoint(
    request: Request,
    _settings: OAuthSettingsDependency,
    session: DatabaseSession,
) -> Response:
    form = await request.form()
    client = _authenticate_client(
        session,
        _form_str(form, "client_id"),
        _form_str(form, "client_secret"),
    )
    if client is None:
        return _oauth_error_response(
            status.HTTP_401_UNAUTHORIZED,
            "invalid_client",
            "Client authentication failed.",
        )

    token = _form_str(form, "token")
    if not token:
        return _oauth_error_response(
            status.HTTP_400_BAD_REQUEST,
            "invalid_request",
            "Missing token parameter.",
        )

    token_digest = hash_oauth_token(token)
    grant_row = None
    if token.startswith(ACCESS_TOKEN_PREFIX):
        grant_row = (
            session.execute(
                text(
                    """
                    SELECT g.id, g.client_id
                    FROM oauth_access_tokens a
                    JOIN oauth_grants g ON g.id = a.grant_id
                    WHERE a.token_hash = :hash
                    """
                ),
                {"hash": token_digest},
            )
            .mappings()
            .one_or_none()
        )
    elif token.startswith(REFRESH_TOKEN_PREFIX):
        grant_row = (
            session.execute(
                text(
                    """
                    SELECT g.id, g.client_id
                    FROM oauth_refresh_tokens r
                    JOIN oauth_grants g ON g.id = r.grant_id
                    WHERE r.token_hash = :hash
                    """
                ),
                {"hash": token_digest},
            )
            .mappings()
            .one_or_none()
        )

    if grant_row is not None and grant_row.client_id == client.client_id:
        session.execute(
            text("SELECT id FROM oauth_grants WHERE id = :id FOR UPDATE"),
            {"id": grant_row.id},
        )
        _revoke_grant(session, grant_row.id, "client", auth_clock())

    return Response(
        status_code=status.HTTP_200_OK,
        headers={"Cache-Control": "no-store"},
    )


def mcp_principal(
    request: Request,
    token: Annotated[str, Depends(_credentials)],
    session: DatabaseSession,
) -> McpPrincipal:
    """Authenticate an MCP caller via either an ela_ app token or an elo_ OAuth token."""
    if not token.startswith(ACCESS_TOKEN_PREFIX):
        if not token.startswith("ela_"):
            raise _invalid_credentials()
        user = current_user(request, token, session)
        return McpPrincipal(user=user, scopes=frozenset(DEFAULT_SCOPES))

    settings = request.app.state.settings
    if not settings.mcp_oauth_enabled or not settings.mcp_oauth_issuer_url:
        raise _invalid_credentials()

    row = (
        session.execute(
            text(
                """
                SELECT g.*, a.expires_at, u.google_subject, u.normalized_email
                FROM oauth_access_tokens a
                JOIN oauth_grants g ON g.id = a.grant_id
                JOIN oauth_clients c ON c.client_id = g.client_id
                JOIN users u ON u.id = g.user_id
                WHERE a.token_hash = :hash
                """
            ),
            {"hash": hash_oauth_token(token)},
        )
        .mappings()
        .one_or_none()
    )
    now = auth_clock()
    if row is None or row.revoked_at is not None:
        raise _invalid_credentials()

    if not _allowed(request, row.normalized_email):
        _revoke_all_user_grants(session, row.user_id, "allowlist", now)
        session.commit()
        raise _account_not_allowed()

    if (
        row.expires_at <= now
        or row.idle_expires_at <= now
        or row.absolute_expires_at <= now
    ):
        raise _invalid_credentials()

    expected_resource = f"{settings.mcp_oauth_issuer_url}/mcp"
    if row.resource != expected_resource:
        raise _invalid_credentials()

    return McpPrincipal(
        user=AuthenticatedUser(
            id=row.user_id,
            google_subject=row.google_subject,
            email=row.normalized_email,
        ),
        scopes=frozenset(row.scopes.split()),
    )


McpPrincipalDependency = Annotated[McpPrincipal, Depends(mcp_principal)]
