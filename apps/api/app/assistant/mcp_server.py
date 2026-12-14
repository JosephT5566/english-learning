import json
import time
from collections.abc import Callable
from contextlib import AbstractContextManager

from anyio import to_thread
from mcp import types
from mcp.server.context import ServerRequestContext
from mcp.server.lowlevel import Server

from app.assistant.tools import (
    AssistantDeadlineExceeded,
    read_tools,
    validate_call,
)
from app.config import Settings
from app.errors import ApiError

PUBLIC_ERROR_CODES = {
    "invalid_tool_call",
    "tool_unavailable",
    "genai_consent_required",
    "rate_limited",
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
        _context: ServerRequestContext,
        _params: types.PaginatedRequestParams | None,
    ) -> types.ListToolsResult:
        return types.ListToolsResult(
            tools=[
                types.Tool(
                    name=spec.name,
                    description=spec.schema["description"],
                    input_schema=spec.schema["parameters"],
                    annotations=types.ToolAnnotations(read_only_hint=True),
                )
                for spec in read_tools().values()
            ]
        )

    async def call_tool(
        context: ServerRequestContext, params: types.CallToolRequestParams
    ) -> types.CallToolResult:
        try:
            name = params.name
            if name not in read_tools():
                return tool_result({"error": "invalid_tool_call"})
            try:
                arguments = validate_call(name, params.arguments or {}, settings)
            except ValueError:
                return tool_result({"error": "invalid_tool_call"})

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
