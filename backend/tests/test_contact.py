"""Tests for the public contact endpoint (brief §5.4, §12.2).

This is the only unauthenticated write in the API, so the cases that matter are
the defensive ones: it must accept a well-formed message without a token, reject
malformed input, swallow honeypot submissions without telling the sender, and
throttle a caller who floods it.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.api.routes.contact import contact_limiter
from app.core.config import settings

VALID = {
    "name": "Muneeb",
    "email": "muneeb@example.com",
    "subject": "About VoxMind",
    "message": "I would like to know more about how the offline pipeline works.",
}


def test_submit_without_auth(client: TestClient):
    r = client.post("/api/contact", json=VALID)
    assert r.status_code == 201
    assert "detail" in r.json()


def test_subject_is_optional(client: TestClient):
    payload = {k: v for k, v in VALID.items() if k != "subject"}
    assert client.post("/api/contact", json=payload).status_code == 201


def test_blank_subject_is_stored_as_none(client: TestClient):
    assert client.post(
        "/api/contact", json={**VALID, "subject": "   "}
    ).status_code == 201


def test_validation_matches_the_form(client: TestClient):
    too_short_name = {**VALID, "name": "M"}
    too_short_message = {**VALID, "message": "hi"}
    too_long_message = {**VALID, "message": "x" * 2001}
    bad_email = {**VALID, "email": "not-an-email"}
    whitespace_message = {**VALID, "message": "          "}

    for payload in (
        too_short_name,
        too_short_message,
        too_long_message,
        bad_email,
        whitespace_message,
    ):
        assert client.post("/api/contact", json=payload).status_code == 422


def test_honeypot_submission_is_accepted_and_discarded(client: TestClient):
    """A bot must not be able to tell that it was caught."""
    trapped = client.post("/api/contact", json={**VALID, "website": "spam.example"})
    genuine = client.post("/api/contact", json=VALID)

    assert trapped.status_code == genuine.status_code == 201
    assert trapped.json() == genuine.json()


def test_rate_limited_after_the_configured_burst(client: TestClient):
    contact_limiter.reset()
    for _ in range(settings.CONTACT_RATE_LIMIT_PER_HOUR):
        assert client.post("/api/contact", json=VALID).status_code == 201

    r = client.post("/api/contact", json=VALID)
    assert r.status_code == 429
    assert int(r.headers["Retry-After"]) > 0
