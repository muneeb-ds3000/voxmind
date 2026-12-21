"""Pytest fixtures.

Each test gets a fresh, isolated **in-memory** SQLite database (StaticPool so
the single in-memory connection is shared within the test). The app's ``get_db``
dependency is overridden to use it, so tests never touch the real ``.db`` file.
"""

from __future__ import annotations

import os

# Must be set BEFORE importing app modules: config reads SECRET_KEY at import
# time and refuses to start without it. Use throwaway values for tests.
os.environ.setdefault("SECRET_KEY", "test-secret-key-not-for-production-use")
os.environ.setdefault("DATABASE_URL", "sqlite://")
# The suite's shared helpers sign up and then log straight in. OTP verification
# is therefore OFF by default here — the same switch the demo fallback uses
# (brief §7.2) — so every module that just needs an authenticated client stays
# simple. ``test_otp.py`` turns it back on to exercise the real flows.
os.environ.setdefault("AUTH_OTP_ENABLED", "false")
# No test may open a socket: console delivery writes to a file instead.
os.environ.setdefault("OTP_DELIVERY", "console")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402

import app.models  # noqa: E402,F401  (registers tables on Base.metadata)
from app.services.provisioning import provisioner  # noqa: E402
from app.api.otp_http import (  # noqa: E402
    login_ip_limiter,
    login_limiter,
    otp_limiter,
    verify_limiter,
)
from app.api.routes.contact import contact_limiter  # noqa: E402
from app.db.base import Base  # noqa: E402
from app.db.session import get_db  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_rate_limiters():
    """Rate limiters are process-wide singletons with hour-long windows.

    Without this, tests would leak throttle state into each other and the
    failure would look like a random 429 in whichever test happened to run
    tenth — so clear the windows around every test.
    """
    otp_limiter.reset()
    login_limiter.reset()
    login_ip_limiter.reset()
    verify_limiter.reset()
    contact_limiter.reset()
    yield
    otp_limiter.reset()
    login_limiter.reset()
    login_ip_limiter.reset()
    verify_limiter.reset()
    contact_limiter.reset()


@pytest.fixture()
def client() -> TestClient:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(
        bind=engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


@pytest.fixture(autouse=True)
def _never_mutate_the_real_ollama_store(monkeypatch):
    """Stop the suite from deleting the developer's actual Ollama models.

    ``cleanup_other_tiers`` legitimately removes other tiers' models when the
    user switches tier (Impl. Ref. §7.4), and it reaches the **real** local
    Ollama server. A test exercising it therefore deleted `gemma3:12b` and
    `gemma3:4b` — about 11 GB — from the machine running pytest.

    The bug hid for as long as the ``ollama`` package was absent: the removal
    helper caught the ImportError and returned False, so the destructive path
    silently did nothing. Installing the package for real-model work turned the
    same test into a data-loss bug, with no test failure to signal it.

    This blocks the mutation for every test by default. A test that wants to
    verify the removal logic monkeypatches ``_remove_ollama`` itself with a
    recording fake, which is what the assertion should be about anyway.
    """
    monkeypatch.setattr(
        provisioner, "_remove_ollama", lambda tag: False, raising=True
    )


@pytest.fixture(autouse=True)
def _streaming_delegates_to_the_plain_call(monkeypatch):
    """Route streamed generation through ``generate_text`` for every test.

    Summarize and Explain stream by default, so they call
    ``generate_text_streamed``. Tests mock ``generate_text`` — and mocking one
    seam while the code uses another meant the suite silently reached the real
    Ollama model, which is slow, non-deterministic, and not what those tests
    mean to exercise.

    Delegating keeps every existing double working and, more importantly, makes
    it impossible for a new test to reach a live model through this path by
    forgetting about it. A test that genuinely wants to exercise streaming
    overrides this with its own patch.
    """
    from app.services.models import ollama_client

    def _delegate(model, prompt, on_delta, host=None, **kwargs):
        try:
            text = ollama_client.generate_text(model, prompt, host=host, **kwargs)
        except TypeError:
            text = ollama_client.generate_text(model, prompt, host=host)
        if text:
            on_delta(text)
        return text.strip()

    monkeypatch.setattr(ollama_client, "generate_text_streamed", _delegate)


@pytest.fixture(autouse=True)
def _heading_judgement_never_reaches_a_live_model(monkeypatch):
    """Make narration decide labels by counting, not by calling Ollama.

    Narrating a document now asks the model which repeated section labels a
    listener can do without. That is one small call in production and a real
    one: a plain Full Text audio test took 6.1 seconds and its result depended
    on a model being installed — the same trap as the streaming seam above, in a
    path no test mentions the model in.

    Redirected at ``labels_to_skip`` — the one seam this feature owns — rather
    than at ``require_ready``, which Summarize, Explain and OCR also call and
    which has tests of its own. The substitute is the module's real counting
    fallback, so what the suite exercises is the behaviour the product uses on a
    machine with no model installed, which most machines running these tests
    are. A test that wants the judged path patches this back.
    """
    from app.services.audio import heading_labels, reader_only

    def _count_instead(text, tier):
        return heading_labels._by_counting(heading_labels.candidates(text))

    monkeypatch.setattr(heading_labels, "labels_to_skip", _count_instead)
    # The same trap, one module over: deciding which lines exist only for a
    # reader is also a model call, from a path no test mentions a model in.
    # Keeping every line is what the product does with no model installed.
    monkeypatch.setattr(reader_only, "lines_to_skip", lambda text, tier: set())
