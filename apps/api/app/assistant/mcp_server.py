import json
import time
from collections.abc import Callable
from contextlib import AbstractContextManager

from anyio import to_thread
from mcp import types
from mcp.server.context import ServerRequestContext
from mcp.server.lowlevel import Server
from mcp.server.transport_security import TransportSecuritySettings

from app.assistant.tools import (
    AssistantDeadlineExceeded,
    ToolSpec,
    model_visible_tools,
    validate_call,
)
from app.config import Settings
from app.errors import ApiError
from app.oauth_core import SUPPORTED_SCOPES

MCP_TOOL_NAMES = frozenset(
    {
        "search_cards",
        "get_due_cards",
        "get_review_stats",
        "propose_cards",
    }
)

TOOL_REQUIRED_SCOPES: dict[str, str] = {
    "search_cards": "mcp:read",
    "get_due_cards": "mcp:read",
    "get_review_stats": "mcp:read",
    "propose_cards": "mcp:propose",
}

# Matches mcp.server.lowlevel.server.Server.streamable_http_app localhost defaults.
DEFAULT_MCP_ALLOWED_HOSTS: tuple[str, ...] = (
    "127.0.0.1:*",
    "localhost:*",
    "[::1]:*",
)
DEFAULT_MCP_ALLOWED_ORIGINS: tuple[str, ...] = (
    "http://127.0.0.1:*",
    "http://localhost:*",
    "http://[::1]:*",
)

PROPOSE_ANNOTATIONS = types.ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    idempotent_hint=True,
    open_world_hint=False,
)

PUBLIC_ERROR_CODES = {
    "invalid_tool_call",
    "tool_unavailable",
    "genai_consent_required",
    "rate_limited",
    "deck_not_found",
    "deck_archived",
    "too_many_cards",
    "too_many_pending_proposals",
}


def _tool_annotations(spec: ToolSpec) -> types.ToolAnnotations:
    if spec.tier == "read":
        return types.ToolAnnotations(read_only_hint=True)
    if spec.name == "propose_cards":
        return PROPOSE_ANNOTATIONS
    raise ValueError(f"missing MCP annotations for non-read tool: {spec.name}")


def _mcp_tools() -> dict[str, ToolSpec]:
    return {
        name: spec
        for name, spec in model_visible_tools().items()
        if name in MCP_TOOL_NAMES
    }


def tool_result(output: dict) -> types.CallToolResult:
    is_error = "error" in output
    if is_error:
        code = output["error"]
        if not isinstance(code, str) or code not in PUBLIC_ERROR_CODES:
            code = "tool_unavailable"
        output = {"error": code}
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=json.dumps(output))],
        structured_content=output,
        is_error=is_error,
    )


def build_mcp_transport_security(
    settings: Settings,
) -> TransportSecuritySettings | None:
    """Build SDK transport security settings when MCP allowlists are configured."""
    if settings.mcp_allowed_hosts is None and settings.mcp_allowed_origins is None:
        return None
    return TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=list(
            DEFAULT_MCP_ALLOWED_HOSTS
            if settings.mcp_allowed_hosts is None
            else settings.mcp_allowed_hosts
        ),
        allowed_origins=list(
            DEFAULT_MCP_ALLOWED_ORIGINS
            if settings.mcp_allowed_origins is None
            else settings.mcp_allowed_origins
        ),
    )


def _request_scopes(context: ServerRequestContext) -> frozenset[str]:
    request = context.request
    if request is None:
        return SUPPORTED_SCOPES
    scopes = getattr(getattr(request, "state", None), "mcp_scopes", None)
    if isinstance(scopes, frozenset):
        return scopes
    return frozenset()


def build_mcp_server(
    open_tools: Callable[
        [ServerRequestContext],
        AbstractContextManager[Callable[[str, dict, float], dict]],
    ],
    settings: Settings,
) -> Server:
    """Build an in-process MCP server with caller-supplied owner binding.

    The trusted factory must create and close its own owner-bound session per call
    inside the worker thread. HTTP callers resolve the verified identity from
    the request context.
    """

    async def list_tools(
        context: ServerRequestContext,
        _params: types.PaginatedRequestParams | None,
    ) -> types.ListToolsResult:
        scopes = _request_scopes(context)
        return types.ListToolsResult(
            tools=[
                types.Tool(
                    name=spec.name,
                    description=spec.schema["description"],
                    input_schema=spec.schema["parameters"],
                    annotations=_tool_annotations(spec),
                )
                for spec in _mcp_tools().values()
                if TOOL_REQUIRED_SCOPES[spec.name] in scopes
            ]
        )

    async def call_tool(
        context: ServerRequestContext, params: types.CallToolRequestParams
    ) -> types.CallToolResult:
        try:
            name = params.name
            if name not in MCP_TOOL_NAMES:
                return tool_result({"error": "invalid_tool_call"})
            required_scope = TOOL_REQUIRED_SCOPES[name]
            if required_scope not in _request_scopes(context):
                request = context.request
                if request is not None and hasattr(request, "state"):
                    request.state.mcp_insufficient_scope = required_scope
                return tool_result({"error": "tool_unavailable"})
            try:
                arguments = validate_call(name, params.arguments or {}, settings)
            except ValueError as error:
                code = (
                    "too_many_cards"
                    if str(error) == "too_many_cards"
                    else "invalid_tool_call"
                )
                return tool_result({"error": code})

            deadline = time.monotonic() + settings.assistant_timeout_seconds

            def execute() -> dict:
                with open_tools(context) as session_tools:
                    return session_tools(name, arguments, deadline)

            try:
                output = await to_thread.run_sync(execute)
            except ApiError as error:
                code = "tool_unavailable"
                if error.code in {"genai_consent_required", "rate_limited"}:
                    code = error.code
                output = {"error": code}
            except AssistantDeadlineExceeded:
                output = {"error": "tool_unavailable"}
            return tool_result(output)
        # Keep private exception details out of both MCP protocol modes.
        except Exception:  # noqa: BLE001
            return tool_result({"error": "tool_unavailable"})

    return Server("english-learning", on_list_tools=list_tools, on_call_tool=call_tool)
