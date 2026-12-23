"""OAuth 2.1 metadata discovery endpoints for the MCP resource server."""

from fastapi import APIRouter, Request, status

from app.errors import ApiError

MCP_OAUTH_SCOPES = ["mcp:read", "mcp:propose"]

router = APIRouter(include_in_schema=False)


def _require_oauth_issuer(request: Request) -> str:
    settings = request.app.state.settings
    if not settings.mcp_oauth_enabled or not settings.mcp_oauth_issuer_url:
        raise ApiError(
            status_code=status.HTTP_404_NOT_FOUND,
            code="endpoint_not_found",
            message="The requested endpoint was not found.",
        )
    return settings.mcp_oauth_issuer_url


@router.get("/.well-known/oauth-protected-resource/mcp")
@router.get("/.well-known/oauth-protected-resource")
def protected_resource_metadata(request: Request) -> dict[str, object]:
    issuer = _require_oauth_issuer(request)
    return {
        "resource": f"{issuer}/mcp",
        "authorization_servers": [issuer],
        "scopes_supported": list(MCP_OAUTH_SCOPES),
        "bearer_methods_supported": ["header"],
    }


@router.get("/.well-known/oauth-authorization-server")
def authorization_server_metadata(request: Request) -> dict[str, object]:
    issuer = _require_oauth_issuer(request)
    return {
        "issuer": issuer,
        "authorization_endpoint": f"{issuer}/oauth/authorize",
        "token_endpoint": f"{issuer}/oauth/token",
        "registration_endpoint": f"{issuer}/oauth/register",
        "revocation_endpoint": f"{issuer}/oauth/revoke",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post"],
        "scopes_supported": list(MCP_OAUTH_SCOPES),
    }
