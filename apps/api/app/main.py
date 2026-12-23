"""FastAPI application construction and resource lifecycle."""

import threading
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.assistant.mcp_routes import open_http_tools
from app.assistant.mcp_routes import router as mcp_router
from app.assistant.mcp_server import build_mcp_server, build_mcp_transport_security
from app.assistant.routes import router as assistant_router
from app.auth import GoogleSmokeTokenVerifier, GoogleTokenVerifier
from app.auth import router as auth_router
from app.config import load_settings
from app.cors import ConfiguredCORSMiddleware
from app.database import (
    create_database_engine,
    create_database_session_factory,
    dispose_database_engine,
)
from app.embedding_cache import QueryEmbeddingCache
from app.embeddings import VertexEmbeddingProvider
from app.errors import register_error_handlers
from app.extraction import router as extraction_router
from app.genai_consent import router as genai_consent_router
from app.generation import VertexGenerationProvider
from app.guest_export import router as guest_export_router
from app.health import router as health_router
from app.oauth import router as oauth_router
from app.oauth_metadata import router as oauth_metadata_router
from app.pending_proposal_routes import router as pending_proposal_router
from app.rate_limit import RateLimiter
from app.reads import router as reads_router
from app.request_context import RequestContextMiddleware
from app.review_dialogue_routes import router as review_dialogue_router
from app.reviews import router as reviews_router
from app.semantic_search import router as semantic_search_router
from app.writes import router as writes_router


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Create and dispose application-scoped resources.

    Args:
        app: FastAPI application receiving the validated settings and engine.

    Yields:
        Control while the application is serving requests.
    """

    settings = load_settings()
    database_engine = create_database_engine(settings)
    database_session_factory = create_database_session_factory(database_engine)

    embedding_provider = VertexEmbeddingProvider()
    generation_provider = VertexGenerationProvider()
    try:
        app.state.generation_provider = generation_provider
        app.state.embedding_provider = embedding_provider
        # Expose application-scoped resources to request handlers.
        app.state.settings = settings
        app.state.rate_limiter = RateLimiter(settings)
        app.state.query_embedding_cache = QueryEmbeddingCache(settings)
        app.state.guest_export_permit = threading.BoundedSemaphore(1)
        app.state.database_engine = database_engine
        app.state.database_session_factory = database_session_factory
        app.state.token_verifier = GoogleTokenVerifier(settings.google_oauth_client_id)
        app.state.smoke_token_verifier = GoogleSmokeTokenVerifier(settings)
        mcp_server = build_mcp_server(open_http_tools, settings)
        transport_security = build_mcp_transport_security(settings)
        transport_kwargs = (
            {}
            if transport_security is None
            else {"transport_security": transport_security}
        )
        mcp_server.streamable_http_app(
            stateless_http=True, json_response=True, **transport_kwargs
        )
        manager = mcp_server.session_manager
        app.state.mcp_http_handler = manager.handle_request
        async with manager.run():
            yield
    finally:
        try:
            try:
                generation_provider.close()
            finally:
                embedding_provider.close()
        finally:
            dispose_database_engine(database_engine)


def create_app() -> FastAPI:
    """Build a new FastAPI application and register its routers.

    Returns:
        A FastAPI application whose resources are owned by lifespan.
    """

    app = FastAPI(title="English Learning API", lifespan=lifespan)
    app.add_middleware(RequestContextMiddleware)
    app.add_middleware(ConfiguredCORSMiddleware)
    register_error_handlers(app)
    app.include_router(health_router)
    app.include_router(guest_export_router)
    app.include_router(auth_router)
    app.include_router(genai_consent_router)
    app.include_router(reads_router)
    app.include_router(writes_router)
    app.include_router(extraction_router)
    app.include_router(assistant_router)
    app.include_router(mcp_router)
    app.include_router(oauth_router)
    app.include_router(oauth_metadata_router)
    app.include_router(pending_proposal_router)
    app.include_router(reviews_router)
    app.include_router(review_dialogue_router)
    app.include_router(semantic_search_router)
    return app
