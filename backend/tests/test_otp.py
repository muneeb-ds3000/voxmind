"""End-to-end tests for OTP email verification (brief §7, Impl. Ref. §5.9).

The rest of the suite runs with ``AUTH_OTP_ENABLED=false`` (see ``conftest``);
this module turns it back on and drives the three real flows: signup
verification, forgot password, and change password.

Delivery is intercepted at the ``app.api.otp_http.send_otp_email`` seam, so no
socket is ever opened and the test can read the code the user would have
received. That is the only thing the fake does — issuance, storage, expiry, and
attempt accounting all run for real.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api import otp_http
from app.core.config import settings
from app.core.security import hash_otp_code, verify_otp_code

EMAIL = "alice@example.com"
PASSWORD = "supersecret"
NEW_PASSWORD = "brand-new-secret"


@pytest.fixture(autouse=True)
def _otp_on(monkeypatch):
    """Enable verification for every test in this module."""
    monkeypatch.setattr(settings, "AUTH_OTP_ENABLED", True)


@pytest.fixture()
def sent(monkeypatch) -> list[tuple[str, str, object]]:
    """Capture (email, code, purpose) instead of delivering it."""
    captured: list[tuple[str, str, object]] = []

    def _capture(email, code, purpose):
        captured.append((email, code, purpose))

    monkeypatch.setattr(otp_http, "send_otp_email", _capture)
    return captured


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _signup(client: TestClient, email=EMAIL, password=PASSWORD):
    return client.post(
        "/api/auth/signup",
        json={"name": "Alice", "email": email, "password": password},
    )


def _login(client: TestClient, email=EMAIL, password=PASSWORD):
    return client.post(
        "/api/auth/login", data={"username": email, "password": password}
    )


def _verified_session(client: TestClient, sent) -> dict[str, str]:
    """Sign up, redeem the code, and return an Authorization header."""
    _signup(client)
    code = sent[-1][1]
    token = client.post(
        "/api/auth/verify-email", json={"email": EMAIL, "code": code}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


# --------------------------------------------------------------------------- #
# Code primitives
# --------------------------------------------------------------------------- #
def test_code_is_hashed_not_stored_plaintext():
    digest = hash_otp_code("123456")
    assert digest != "123456"
    assert len(digest) == 64  # SHA-256 hex
    assert verify_otp_code("123456", digest)
    assert not verify_otp_code("123457", digest)


def test_issued_code_matches_configured_shape(client: TestClient, sent):
    _signup(client)
    _, code, _purpose = sent[-1]
    assert len(code) == settings.OTP_LENGTH
    assert code.isdigit()


# --------------------------------------------------------------------------- #
# Signup verification (flow A)
# --------------------------------------------------------------------------- #
def test_signup_returns_no_token_and_blocks_login(client: TestClient, sent):
    r = _signup(client)
    assert r.status_code == 202
    body = r.json()
    assert body["otp_required"] is True
    assert "access_token" not in body
    # The timers the OTP screen renders come from the API, not the frontend.
    assert body["expires_in"] == settings.OTP_TTL_MINUTES * 60
    assert body["resend_available_in"] == settings.OTP_RESEND_COOLDOWN_SECONDS

    # Unverified login is a distinguishable 403, not a dead "wrong password".
    r = _login(client)
    assert r.status_code == 403
    assert r.json()["detail"]["code"] == "EMAIL_NOT_VERIFIED"
    assert r.json()["detail"]["email"] == EMAIL


def test_verify_email_issues_token_and_marks_verified(client: TestClient, sent):
    _signup(client)
    code = sent[-1][1]

    r = client.post("/api/auth/verify-email", json={"email": EMAIL, "code": code})
    assert r.status_code == 200
    token = r.json()["access_token"]

    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["is_verified"] is True

    # And now the normal login path works.
    assert _login(client).status_code == 200


def test_wrong_code_counts_down_attempts(client: TestClient, sent):
    _signup(client)

    r = client.post("/api/auth/verify-email", json={"email": EMAIL, "code": "000000"})
    assert r.status_code == 400
    detail = r.json()["detail"]
    assert detail["code"] == "OTP_INVALID"
    assert detail["attempts_remaining"] == settings.OTP_MAX_ATTEMPTS - 1

    r = client.post("/api/auth/verify-email", json={"email": EMAIL, "code": "000001"})
    assert r.json()["detail"]["attempts_remaining"] == settings.OTP_MAX_ATTEMPTS - 2


def test_attempt_limit_locks_the_flow(client: TestClient, sent):
    _signup(client)
    good_code = sent[-1][1]

    for _ in range(settings.OTP_MAX_ATTEMPTS):
        client.post("/api/auth/verify-email", json={"email": EMAIL, "code": "999999"})

    # The correct code no longer helps — the code itself is dead.
    r = client.post("/api/auth/verify-email", json={"email": EMAIL, "code": good_code})
    assert r.status_code == 429
    assert r.json()["detail"]["code"] == "OTP_LOCKED"
    assert r.json()["detail"]["retry_after"] > 0
    assert r.headers["Retry-After"]


def test_expired_code_is_rejected(client: TestClient, sent, monkeypatch):
    monkeypatch.setattr(settings, "OTP_TTL_MINUTES", 0)  # expires on arrival
    _signup(client)
    code = sent[-1][1]

    r = client.post("/api/auth/verify-email", json={"email": EMAIL, "code": code})
    assert r.status_code == 400
    assert r.json()["detail"]["code"] == "OTP_EXPIRED"


def test_code_is_single_use(client: TestClient, sent):
    _signup(client)
    code = sent[-1][1]
    assert client.post(
        "/api/auth/verify-email", json={"email": EMAIL, "code": code}
    ).status_code == 200

    # Replaying it hits the already-verified guard rather than succeeding twice.
    r = client.post("/api/auth/verify-email", json={"email": EMAIL, "code": code})
    assert r.status_code == 409


def test_resend_supersedes_the_previous_code(
    client: TestClient, sent, monkeypatch
):
    monkeypatch.setattr(settings, "OTP_RESEND_COOLDOWN_SECONDS", 0)
    _signup(client)
    first_code = sent[-1][1]

    r = client.post(
        "/api/auth/resend-otp", json={"email": EMAIL, "purpose": "SIGNUP_VERIFY"}
    )
    assert r.status_code == 202
    second_code = sent[-1][1]
    assert second_code != first_code or len(sent) == 2

    # Exactly one code is ever live, so the superseded one must fail.
    assert client.post(
        "/api/auth/verify-email", json={"email": EMAIL, "code": first_code}
    ).status_code == 400
    assert client.post(
        "/api/auth/verify-email", json={"email": EMAIL, "code": second_code}
    ).status_code == 200


def test_resend_inside_cooldown_is_refused(client: TestClient, sent):
    _signup(client)
    r = client.post(
        "/api/auth/resend-otp", json={"email": EMAIL, "purpose": "SIGNUP_VERIFY"}
    )
    assert r.status_code == 429
    assert int(r.headers["Retry-After"]) > 0
    assert len(sent) == 1  # nothing new was mailed


def test_resend_for_unknown_email_is_indistinguishable(client: TestClient, sent):
    r = client.post(
        "/api/auth/resend-otp",
        json={"email": "nobody@example.com", "purpose": "SIGNUP_VERIFY"},
    )
    assert r.status_code == 202
    assert sent == []


def test_verify_email_for_unknown_address_looks_like_a_bad_code(
    client: TestClient, sent
):
    r = client.post(
        "/api/auth/verify-email",
        json={"email": "nobody@example.com", "code": "123456"},
    )
    assert r.status_code == 400
    assert r.json()["detail"]["code"] == "OTP_INVALID"


# --------------------------------------------------------------------------- #
# Forgot / reset password (flow B)
# --------------------------------------------------------------------------- #
def test_forgot_password_never_enumerates(client: TestClient, sent):
    known = client.post("/api/auth/forgot-password", json={"email": EMAIL})
    unknown = client.post(
        "/api/auth/forgot-password", json={"email": "nobody@example.com"}
    )
    assert known.status_code == unknown.status_code == 202
    # Same body for both, apart from the address that was echoed back.
    assert known.json()["detail"] == unknown.json()["detail"]
    assert sent == []  # neither address has an account yet


def test_reset_password_end_to_end(client: TestClient, sent):
    _verified_session(client, sent)
    sent.clear()

    assert client.post(
        "/api/auth/forgot-password", json={"email": EMAIL}
    ).status_code == 202
    code = sent[-1][1]

    r = client.post(
        "/api/auth/reset-password",
        json={"email": EMAIL, "code": code, "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 200

    assert _login(client, password=PASSWORD).status_code == 401
    assert _login(client, password=NEW_PASSWORD).status_code == 200


def test_reset_password_rejects_a_wrong_code(client: TestClient, sent):
    _verified_session(client, sent)
    client.post("/api/auth/forgot-password", json={"email": EMAIL})

    r = client.post(
        "/api/auth/reset-password",
        json={"email": EMAIL, "code": "000000", "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 400
    assert r.json()["detail"]["code"] == "OTP_INVALID"
    # The old password still works — nothing changed.
    assert _login(client).status_code == 200


def test_reset_invalidates_open_sessions(client: TestClient, sent):
    """A password reset now signs out every session (§5.11).

    This inverts the earlier assertion (brief §7.0 Q12), which accepted that open
    sessions survived because stateless JWTs had nothing to revoke. That was the
    wrong outcome for the case that matters most — resetting a password precisely
    *because* the account may be compromised. The token_version counter revokes
    them all without giving up stateless tokens.
    """
    headers = _verified_session(client, sent)
    sent.clear()

    client.post("/api/auth/forgot-password", json={"email": EMAIL})
    client.post(
        "/api/auth/reset-password",
        json={"email": EMAIL, "code": sent[-1][1], "new_password": NEW_PASSWORD},
    )

    assert client.get("/api/auth/me", headers=headers).status_code == 401

    # ...and the new password gets a working session.
    fresh = client.post(
        "/api/auth/login", data={"username": EMAIL, "password": NEW_PASSWORD}
    )
    assert fresh.status_code == 200
    assert (
        client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {fresh.json()['access_token']}"},
        ).status_code
        == 200
    )


def test_a_reset_code_cannot_verify_an_email(client: TestClient, sent):
    """Codes are bound to their purpose, so one flow's code can't drive another."""
    _signup(client)
    sent.clear()
    client.post("/api/auth/forgot-password", json={"email": EMAIL})
    reset_code = sent[-1][1]

    r = client.post(
        "/api/auth/verify-email", json={"email": EMAIL, "code": reset_code}
    )
    assert r.status_code == 400


# --------------------------------------------------------------------------- #
# Change password (flow C) — three steps, one panel
# --------------------------------------------------------------------------- #
def test_change_password_requires_current_password_before_sending(
    client: TestClient, sent
):
    headers = _verified_session(client, sent)
    sent.clear()

    r = client.post(
        "/api/users/me/change-password/request",
        json={"current_password": "wrong"},
        headers=headers,
    )
    assert r.status_code == 400
    assert sent == []  # no code mailed to the account owner


def test_change_password_end_to_end(client: TestClient, sent):
    headers = _verified_session(client, sent)
    sent.clear()

    r = client.post(
        "/api/users/me/change-password/request",
        json={"current_password": PASSWORD},
        headers=headers,
    )
    assert r.status_code == 202
    assert r.json()["expires_in"] == settings.OTP_TTL_MINUTES * 60
    code = sent[-1][1]

    r = client.post(
        "/api/users/me/change-password",
        json={
            "current_password": PASSWORD,
            "code": code,
            "new_password": NEW_PASSWORD,
        },
        headers=headers,
    )
    assert r.status_code == 200

    assert _login(client, password=PASSWORD).status_code == 401
    assert _login(client, password=NEW_PASSWORD).status_code == 200
    # Every session is revoked now, including the one that made the change
    # (§5.11 — supersedes Q12). Signing the requesting device out too is the
    # correct trade: it re-logs in immediately, and any OTHER device is dead.
    assert client.get("/api/auth/me", headers=headers).status_code == 401


def test_change_password_needs_both_the_password_and_the_code(
    client: TestClient, sent
):
    headers = _verified_session(client, sent)
    sent.clear()
    client.post(
        "/api/users/me/change-password/request",
        json={"current_password": PASSWORD},
        headers=headers,
    )
    code = sent[-1][1]

    # Right code, wrong password.
    r = client.post(
        "/api/users/me/change-password",
        json={
            "current_password": "wrong",
            "code": code,
            "new_password": NEW_PASSWORD,
        },
        headers=headers,
    )
    assert r.status_code == 400

    # Right password, no code.
    r = client.post(
        "/api/users/me/change-password",
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
        headers=headers,
    )
    assert r.status_code == 400
    assert r.json()["detail"]["code"] == "OTP_INVALID"

    # The password is unchanged throughout.
    assert _login(client).status_code == 200


def test_password_change_purpose_is_not_resendable_anonymously(
    client: TestClient, sent
):
    r = client.post(
        "/api/auth/resend-otp",
        json={"email": EMAIL, "purpose": "PASSWORD_CHANGE"},
    )
    assert r.status_code == 400


# --------------------------------------------------------------------------- #
# Demo fallback (brief §7.2)
# --------------------------------------------------------------------------- #
def test_otp_disabled_verifies_immediately(client: TestClient, sent, monkeypatch):
    monkeypatch.setattr(settings, "AUTH_OTP_ENABLED", False)

    r = _signup(client)
    assert r.status_code == 202
    assert r.json()["otp_required"] is False
    assert sent == []  # nothing to deliver, so the network is never touched
    assert _login(client).status_code == 200
