"""Errors for the model-runtime subsystem.

Kept in their own module so both ``registry`` and ``ollama_client`` can import
them without a circular dependency (the registry calls into the Ollama client
for its presence checks).
"""

from __future__ import annotations


class ModelUnavailableError(RuntimeError):
    """A required engine, model, or the Ollama server is not available.

    Raised with a **short, actionable** message (what to install / start), which
    the pipeline surfaces as a sanitized FAILED status (FR-21) while the full
    detail is logged server-side. Never carries a stack trace to the client.
    """
