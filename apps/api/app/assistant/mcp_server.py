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
    SessionTools,
    read_tools,
    validate_call,
)
from app.config import Settings
from app.errors import ApiError


def tool_result(output: dict) -> types.CallToolResult:
    is_error = "error" in output
    if is_error:
        output = {"error": output["error"]}
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=json.dumps(output))],
        structured_content=output,
        is_error=is_error,
    )


def build_mcp_server(
    open_tools: Callable[[], AbstractContextManager[SessionTools]], settings: Settings
) -> Server[None]:
    """Build an in-process MCP server with caller-supplied owner binding."""

    async def list_tools(
        _context: ServerRequestContext[None],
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
        _context: ServerRequestContext[None], params: types.CallToolRequestParams
    ) -> types.CallToolResult:
        name = params.name
        if name not in read_tools():
            return tool_result({"error": "invalid_tool_call"})
        try:
            arguments = validate_call(name, params.arguments or {}, settings)
        except ValueError:
            return tool_result({"error": "invalid_tool_call"})

        deadline = time.monotonic() + settings.assistant_timeout_seconds

        def execute() -> dict:
            with open_tools() as session_tools:
                return session_tools(name, arguments, deadline)

        try:
            output = await to_thread.run_sync(execute)
        except ApiError as error:
            code = "tool_unavailable"
            if error.code == "genai_consent_required":
                code = error.code
            output = {"error": code}
        except AssistantDeadlineExceeded:
            output = {"error": "tool_unavailable"}
        return tool_result(output)

    return Server("english-learning", on_list_tools=list_tools, on_call_tool=call_tool)
