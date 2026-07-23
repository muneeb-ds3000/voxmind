"""VoxMind backend application entrypoint.

Run with:  uvicorn app.main:app --reload

Importing ``app.core.config`` here means the process refuses to start if
``SECRET_KEY`` is missing — there is no insecure default. CORS simply permits
the local Next.js frontend.

Network posture: every processing stage (OCR, summarization, explanation, image
description, TTS) runs locally and makes no outbound calls. The single
documented exception is OTP email delivery (Impl. Ref. §5.9), which is sent
server-side by ``services.email`` and can be switched off entirely with
``AUTH_OTP_ENABLED=false``.
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import (
    audio,
    auth,
    contact,
    files,
    history,
    setup,
    system,
    users,
)
from app.core.config import settings

app = FastAPI(
    title=settings.PROJECT_NAME,
    version="0.1.0",
    description=(
        "VoxMind — fully offline, local-first multimodal content understanding "
        "and audio generation. Document/image input, tier-adaptive OCR + LLM "
        "understanding, and text-to-speech. JWT bearer auth over the OAuth2 "
        "password flow; every processing stage runs locally."
    ),
)

# Allow the local frontend origin(s). No wildcard — only configured origins.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Mount feature routers under the API prefix (e.g. /api/auth, /api/users).
app.include_router(auth.router, prefix=settings.API_PREFIX)
app.include_router(users.router, prefix=settings.API_PREFIX)
app.include_router(files.router, prefix=settings.API_PREFIX)
app.include_router(audio.router, prefix=settings.API_PREFIX)
app.include_router(history.router, prefix=settings.API_PREFIX)
app.include_router(system.router, prefix=settings.API_PREFIX)
app.include_router(setup.router, prefix=settings.API_PREFIX)
app.include_router(contact.router, prefix=settings.API_PREFIX)


@app.get("/health", tags=["health"], summary="Service health check")
def health() -> dict[str, str]:
    """Lightweight liveness probe."""
    return {"status": "ok"}
