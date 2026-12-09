"""Authenticated HTTP transport for the read-only MCP server."""

import logging
from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import APIRouter, Request, Response
from mcp.server.context import ServerRequestContext
from starlette.types import Receive, Scope, Send

from app.assistant.tools import SessionTools
from app.auth import CurrentUserDependency
from app.database import bind_owner

router = APIRouter()

# The SDK includes raw request headers in these warnings.
logging.getLogger("mcp.server.transport_security").addFilter(
    lambda record: (
        not record.getMessage().startswith(
            ("Invalid Host header:", "Invalid Origin header:")
        )
    )
)


@contextmanager
def open_http_tools(context: ServerRequestContext) -> Iterator[SessionTools]:
    request = context.request
    owner_id = (
        getattr(request.state, "mcp_owner_id", None)
        if isinstance(request, Request)
        else None
    )
    if type(owner_id) is not int or owner_id <= 0:
        raise ValueError("MCP tool execution requires an authenticated owner")

    state = request.app.state
    with state.database_session_factory() as session:
        bind_owner(session, owner_id)
        yield SessionTools(session, owner_id, state.settings, state.embedding_provider)


class MCPResponse(Response):
    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # Delegate directly so the SDK request retains the FastAPI app in scope.
        await scope["app"].state.mcp_http_handler(scope, receive, send)


@router.api_route("/mcp", methods=["POST", "GET", "DELETE"], include_in_schema=False)
async def mcp_http(request: Request, user: CurrentUserDependency) -> Response:
    request.state.mcp_owner_id = user.id
    # FastAPI closes the auth session before the SDK reads the request body.
    return MCPResponse()
