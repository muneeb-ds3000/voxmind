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
from app.api.otp_http import otp_limiter  # noqa: E402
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
    contact_limiter.reset()
    yield
    otp_limiter.reset()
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
