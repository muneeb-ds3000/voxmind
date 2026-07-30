"""Tests for bulk session revocation via ``token_version`` (§5.11).

The behaviour being fixed: §5.2 chose stateless JWTs, so a token stayed valid
until it expired. Changing your password therefore signed out only the device
that made the request — a token on another machine kept working, which is exactly
backwards for the situation where someone changes their password *because* they
think the account is compromised.

Every token embeds the version it was minted under, and the version is bumped on
any password change, so all previously-issued tokens die at once.
"""

from __future__ import annotations

import jwt
import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.security import TOKEN_VERSION_CLAIM, create_access_token

PASSWORD = "supersecret"
NEW_PASSWORD = "evenmoresecret"


def _signup_and_login(client: TestClient, email: str) -> str:
    """Return a bearer token for a fresh account (OTP is off in tests)."""
    client.post(
        "/api/auth/signup",
        json={"name": "Revoker", "email": email, "password": PASSWORD},
    )
    r = client.post("/api/auth/login", data={"username": email, "password": PASSWORD})
    return r.json()["access_token"]


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


# --------------------------------------------------------------------------- #
# The token carries its version
# --------------------------------------------------------------------------- #
def test_login_token_embeds_the_version_claim(client: TestClient):
    token = _signup_and_login(client, "claim@x.com")
    claims = jwt.decode(
        token, settings.SECRET_KEY, algorithms=[settings.JWT_ALGORITHM]
    )
    assert claims[TOKEN_VERSION_CLAIM] == 1


def test_a_valid_token_still_works(client: TestClient):
    token = _signup_and_login(client, "valid@x.com")
    assert client.get("/api/auth/me", headers=_auth(token)).status_code == 200


# --------------------------------------------------------------------------- #
# The point of the feature: OTHER devices are signed out
# --------------------------------------------------------------------------- #
def test_change_password_revokes_a_token_held_on_another_device(client: TestClient):
    email = "twodevices@x.com"
    device_a = _signup_and_login(client, email)
    # A second login = the same account signed in somewhere else.
    device_b = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]

    assert client.get("/api/auth/me", headers=_auth(device_b)).status_code == 200

    changed = client.post(
        "/api/users/me/change-password",
        headers=_auth(device_a),
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert changed.status_code in (200, 204), changed.text

    # The device that made the change is signed out too — expected; it re-logs in.
    assert client.get("/api/auth/me", headers=_auth(device_a)).status_code == 401
    # The one that matters: the OTHER device is dead as well.
    assert client.get("/api/auth/me", headers=_auth(device_b)).status_code == 401


def test_logging_in_again_after_the_change_works(client: TestClient):
    email = "relogin@x.com"
    _signup_and_login(client, email)
    client.post(
        "/api/users/me/change-password",
        headers=_auth(
            client.post(
                "/api/auth/login", data={"username": email, "password": PASSWORD}
            ).json()["access_token"]
        ),
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )

    fresh = client.post(
        "/api/auth/login", data={"username": email, "password": NEW_PASSWORD}
    )
    assert fresh.status_code == 200
    assert client.get("/api/auth/me", headers=_auth(fresh.json()["access_token"])).status_code == 200


def test_a_failed_password_change_revokes_nothing(client: TestClient):
    """A wrong current password must not sign anyone out."""
    token = _signup_and_login(client, "wrongpw@x.com")
    r = client.post(
        "/api/users/me/change-password",
        headers=_auth(token),
        json={"current_password": "not-the-password", "new_password": NEW_PASSWORD},
    )
    assert r.status_code >= 400
    assert client.get("/api/auth/me", headers=_auth(token)).status_code == 200


# --------------------------------------------------------------------------- #
# Forged / stale claims
# --------------------------------------------------------------------------- #
def test_a_token_with_a_stale_version_is_rejected(client: TestClient):
    token = _signup_and_login(client, "stale@x.com")
    claims = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])

    forged = create_access_token(subject=claims["sub"], token_version=999)
    assert client.get("/api/auth/me", headers=_auth(forged)).status_code == 401


def test_a_token_with_no_version_claim_is_rejected(client: TestClient):
    """Tokens minted before this claim existed must not bypass revocation.

    Treating a missing claim as valid would leave a permanent hole; the cost of
    rejecting it is one re-login for sessions predating the upgrade.
    """
    token = _signup_and_login(client, "noclaim@x.com")
    claims = jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])

    legacy = create_access_token(subject=claims["sub"])  # no token_version
    assert client.get("/api/auth/me", headers=_auth(legacy)).status_code == 401


def test_set_password_bumps_the_version():
    """The OTP reset and OTP-confirmed change flows both go through set_password.

    A unit test rather than an endpoint one: those routes need a mailed code, and
    the property under test is simply that this function revokes. (``SessionLocal``
    is deliberately not used — it is a different database from the test client's.)
    """
    from app.crud import user as user_crud

    class _StubDb:
        def add(self, _obj): ...
        def commit(self): ...
        def refresh(self, _obj): ...

    class _StubUser:
        hashed_password = "old"
        token_version = 7

    user = _StubUser()
    user_crud.set_password(_StubDb(), user, NEW_PASSWORD)

    assert user.token_version == 8
    assert user.hashed_password != "old"


@pytest.mark.parametrize("endpoint", ["/api/auth/me", "/api/users/me", "/api/files"])
def test_revocation_applies_to_every_protected_endpoint(
    client: TestClient, endpoint: str
):
    """The check lives in get_current_user, so it covers the whole surface."""
    email = f"surface{endpoint.count('/')}@x.com"
    token = _signup_and_login(client, email)
    assert client.get(endpoint, headers=_auth(token)).status_code == 200

    client.post(
        "/api/users/me/change-password",
        headers=_auth(token),
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert client.get(endpoint, headers=_auth(token)).status_code == 401
