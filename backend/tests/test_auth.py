"""Smoke tests for the Authentication & User Management module.

Covers the brief's required cases plus the profile/change-password loop:
  * successful signup (and that the hash never leaks)
  * successful login + /me
  * wrong password -> 401
  * duplicate email -> 409
  * protected route without a token -> 401

These run with ``AUTH_OTP_ENABLED=false`` (set in ``conftest``), which is the
documented demo fallback: signup verifies the account immediately, so a new user
can log in straight away. The verification flows themselves live in
``test_otp.py``, which turns the switch back on.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

EMAIL = "alice@example.com"
PASSWORD = "supersecret"


def _signup(client: TestClient, name="Alice", email=EMAIL, password=PASSWORD):
    return client.post(
        "/api/auth/signup",
        json={"name": name, "email": email, "password": password},
    )


def _login(client: TestClient, email=EMAIL, password=PASSWORD):
    # OAuth2 password flow uses form-encoded data (username = email).
    return client.post(
        "/api/auth/login",
        data={"username": email, "password": password},
    )


def _auth_header(client: TestClient) -> dict[str, str]:
    token = _login(client).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


# --- health ---------------------------------------------------------------

def test_health(client: TestClient):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}


# --- signup ---------------------------------------------------------------

def test_signup_success_and_no_hash_leak(client: TestClient):
    r = _signup(client)
    # 202, not 201: signup starts a flow, it doesn't hand back a session.
    assert r.status_code == 202
    data = r.json()
    assert data["email"] == EMAIL
    # OTP is off here, so no code is needed and no token is issued either way.
    assert data["otp_required"] is False
    # Signup never returns a token — one is issued only by login or verify-email.
    assert "access_token" not in data
    # The password hash must never be returned (SRS 2.4.6).
    assert "hashed_password" not in data
    assert "password" not in data

    # The user record itself is intact and readable once signed in.
    me = client.get("/api/auth/me", headers=_auth_header(client)).json()
    assert me["name"] == "Alice"
    assert me["role"] == "user"
    assert me["is_active"] is True
    assert me["is_verified"] is True
    assert isinstance(me["id"], int)
    assert "created_at" in me
    assert "hashed_password" not in me


def test_signup_password_too_short_422(client: TestClient):
    r = _signup(client, password="short")  # < 8 chars
    assert r.status_code == 422


def test_duplicate_email_409(client: TestClient):
    assert _signup(client).status_code == 202
    r = _signup(client)  # same email again
    assert r.status_code == 409


# --- login + me -----------------------------------------------------------

def test_login_and_me(client: TestClient):
    _signup(client)
    r = _login(client)
    assert r.status_code == 200
    body = r.json()
    assert body["token_type"] == "bearer"
    token = body["access_token"]
    assert token

    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["email"] == EMAIL


def test_wrong_password_401(client: TestClient):
    _signup(client)
    r = _login(client, password="wrong-password")
    assert r.status_code == 401


def test_login_unknown_email_401(client: TestClient):
    r = _login(client, email="nobody@example.com")
    assert r.status_code == 401


# --- protected routes require a valid token -------------------------------

def test_protected_route_without_token_401(client: TestClient):
    assert client.get("/api/auth/me").status_code == 401
    assert client.get("/api/users/me").status_code == 401
    assert client.get("/api/users/me/voices").status_code == 401


def test_protected_route_invalid_token_401(client: TestClient):
    bad = {"Authorization": "Bearer not-a-real-token"}
    assert client.get("/api/auth/me", headers=bad).status_code == 401


# --- profile + change password loop --------------------------------------

def test_get_and_update_profile(client: TestClient):
    _signup(client)
    headers = _auth_header(client)

    r = client.get("/api/users/me", headers=headers)
    assert r.status_code == 200
    assert r.json()["name"] == "Alice"

    r = client.patch("/api/users/me", json={"name": "Alice B."}, headers=headers)
    assert r.status_code == 200
    assert r.json()["name"] == "Alice B."


def test_cleaner_listening_defaults_on_and_round_trips(client: TestClient):
    """A new account gets the cleaner narration; the switch can turn it off."""
    _signup(client)
    headers = _auth_header(client)

    assert client.get("/api/users/me", headers=headers).json()[
        "tts_skip_redundant_headings"
    ] is True

    r = client.patch(
        "/api/users/me",
        json={"name": "Alice", "tts_skip_redundant_headings": False},
        headers=headers,
    )
    assert r.status_code == 200
    assert r.json()["tts_skip_redundant_headings"] is False
    assert client.get("/api/users/me", headers=headers).json()[
        "tts_skip_redundant_headings"
    ] is False


def test_a_name_only_update_leaves_narration_preferences_alone(client: TestClient):
    """The bug this prevents: renaming yourself silently resets your settings."""
    _signup(client)
    headers = _auth_header(client)
    client.patch(
        "/api/users/me",
        json={"name": "Alice", "tts_skip_redundant_headings": False},
        headers=headers,
    )

    client.patch("/api/users/me", json={"name": "Alice B."}, headers=headers)

    assert client.get("/api/users/me", headers=headers).json()[
        "tts_skip_redundant_headings"
    ] is False


def test_change_password_flow(client: TestClient):
    _signup(client)
    headers = _auth_header(client)

    # Wrong current password -> 400
    r = client.post(
        "/api/users/me/change-password",
        json={"current_password": "nope", "new_password": "newsecret123"},
        headers=headers,
    )
    assert r.status_code == 400

    # Correct current password -> 200
    r = client.post(
        "/api/users/me/change-password",
        json={"current_password": PASSWORD, "new_password": "newsecret123"},
        headers=headers,
    )
    assert r.status_code == 200

    # Old password no longer works; new one does.
    assert _login(client, password=PASSWORD).status_code == 401
    assert _login(client, password="newsecret123").status_code == 200


def test_logout_is_noop_ack(client: TestClient):
    _signup(client)
    headers = _auth_header(client)
    r = client.post("/api/auth/logout", headers=headers)
    assert r.status_code == 200
    assert "detail" in r.json()
