"""Tests for profile pictures (§5.12).

The behaviour that matters is mostly defensive: an avatar is a user-supplied image
that gets stored and served back, so the risky parts are what we accept, what we
store, and who can read it.

No remote lookup (Gravatar and friends) is tested because none exists — hashing a
user's email to a third party on every page load would be a second, recurring
network exception beyond the documented OTP one (§5.9).
"""

from __future__ import annotations

import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.core.config import settings
from app.services import avatar as avatar_service

PASSWORD = "supersecret"


@pytest.fixture(autouse=True)
def _tmp_storage(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))


def _auth(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": "Ava Tar", "email": email, "password": PASSWORD},
    )
    token = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _png(width: int = 400, height: int = 400, colour=(80, 150, 255)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), colour).save(buf, format="PNG")
    return buf.getvalue()


def _upload(client: TestClient, headers, content: bytes, name="me.png", mime="image/png"):
    return client.put(
        "/api/users/me/avatar",
        headers=headers,
        files={"file": (name, content, mime)},
    )


# --------------------------------------------------------------------------- #
# Happy path
# --------------------------------------------------------------------------- #
def test_upload_then_fetch(client: TestClient):
    headers = _auth(client, "up@x.com")
    r = _upload(client, headers, _png())
    assert r.status_code == 200, r.text
    assert r.json()["has_avatar"] is True

    got = client.get("/api/users/me/avatar", headers=headers)
    assert got.status_code == 200
    assert got.headers["content-type"] == "image/png"
    assert len(got.content) > 0


def test_no_avatar_is_404_not_an_error(client: TestClient):
    """The initials fallback is the normal case, so absence must be cheap."""
    headers = _auth(client, "none@x.com")
    assert client.get("/api/users/me/avatar", headers=headers).status_code == 404
    assert client.get("/api/users/me", headers=headers).json()["has_avatar"] is False


def test_remove_returns_to_initials(client: TestClient):
    headers = _auth(client, "rm@x.com")
    _upload(client, headers, _png())

    r = client.delete("/api/users/me/avatar", headers=headers)
    assert r.status_code == 200
    assert r.json()["has_avatar"] is False
    assert client.get("/api/users/me/avatar", headers=headers).status_code == 404


def test_remove_is_idempotent(client: TestClient):
    headers = _auth(client, "rm2@x.com")
    assert client.delete("/api/users/me/avatar", headers=headers).status_code == 200
    assert client.delete("/api/users/me/avatar", headers=headers).status_code == 200


def test_uploading_again_replaces_the_previous_one(client: TestClient):
    headers = _auth(client, "replace@x.com")
    _upload(client, headers, _png(colour=(255, 0, 0)))
    first = client.get("/api/users/me/avatar", headers=headers).content

    _upload(client, headers, _png(colour=(0, 255, 0)))
    second = client.get("/api/users/me/avatar", headers=headers).content
    assert first != second


# --------------------------------------------------------------------------- #
# Normalization — the stored file is ours, not theirs
# --------------------------------------------------------------------------- #
def test_stored_image_is_a_capped_square(client: TestClient):
    """Wide input is centre-cropped and bounded, so one upload can't eat disk."""
    headers = _auth(client, "square@x.com")
    _upload(client, headers, _png(width=1200, height=600))

    data = client.get("/api/users/me/avatar", headers=headers).content
    with Image.open(io.BytesIO(data)) as img:
        assert img.width == img.height
        assert img.width <= settings.AVATAR_MAX_PX


def test_exif_is_stripped(client: TestClient):
    """Phone photos carry GPS. Re-encoding must not pass it through."""
    buf = io.BytesIO()
    img = Image.new("RGB", (300, 300), (10, 20, 30))
    exif = img.getexif()
    exif[271] = "SecretCameraMake"      # Make
    img.save(buf, format="JPEG", exif=exif)

    headers = _auth(client, "exif@x.com")
    _upload(client, headers, buf.getvalue(), name="p.jpg", mime="image/jpeg")

    data = client.get("/api/users/me/avatar", headers=headers).content
    with Image.open(io.BytesIO(data)) as stored:
        assert not dict(stored.getexif())
    assert b"SecretCameraMake" not in data


def test_output_is_always_png_whatever_went_in(client: TestClient):
    headers = _auth(client, "jpeg@x.com")
    buf = io.BytesIO()
    Image.new("RGB", (200, 200), (1, 2, 3)).save(buf, format="JPEG")
    _upload(client, headers, buf.getvalue(), name="p.jpg", mime="image/jpeg")

    data = client.get("/api/users/me/avatar", headers=headers).content
    with Image.open(io.BytesIO(data)) as stored:
        assert stored.format == "PNG"


# --------------------------------------------------------------------------- #
# Rejections
# --------------------------------------------------------------------------- #
def test_non_image_bytes_are_rejected(client: TestClient):
    headers = _auth(client, "bogus@x.com")
    r = _upload(client, headers, b"this is definitely not an image")
    assert r.status_code == 400


def test_wrong_content_type_is_rejected(client: TestClient):
    headers = _auth(client, "pdf@x.com")
    r = _upload(client, headers, _png(), name="x.pdf", mime="application/pdf")
    assert r.status_code == 400


def test_empty_file_is_rejected(client: TestClient):
    headers = _auth(client, "empty@x.com")
    assert _upload(client, headers, b"").status_code == 400


def test_oversized_upload_is_rejected(client: TestClient, monkeypatch):
    monkeypatch.setattr(settings, "AVATAR_MAX_UPLOAD_KB", 1)
    headers = _auth(client, "big@x.com")
    r = _upload(client, headers, _png(width=900, height=900))
    assert r.status_code == 400
    assert "KB" in r.json()["detail"]


def test_decompression_bomb_ceiling_is_enforced(monkeypatch, tmp_path):
    """A small file that expands hugely must fail during the guarded decode."""
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "s"))
    monkeypatch.setattr(settings, "AVATAR_MAX_DECODED_PIXELS", 1000)

    with pytest.raises(avatar_service.InvalidAvatarError):
        avatar_service.save_avatar(1, _png(width=500, height=500))


# --------------------------------------------------------------------------- #
# Isolation — avatars are private files like any other
# --------------------------------------------------------------------------- #
def test_avatar_requires_auth(client: TestClient):
    assert client.get("/api/users/me/avatar").status_code == 401
    assert client.delete("/api/users/me/avatar").status_code == 401


def test_each_user_only_ever_sees_their_own(client: TestClient):
    """The route is scoped to the caller, so there is no id to tamper with."""
    alice = _auth(client, "alice_av@x.com")
    _upload(client, alice, _png(colour=(255, 0, 0)))
    bob = _auth(client, "bob_av@x.com")

    assert client.get("/api/users/me/avatar", headers=bob).status_code == 404
    _upload(client, bob, _png(colour=(0, 0, 255)))
    assert (
        client.get("/api/users/me/avatar", headers=alice).content
        != client.get("/api/users/me/avatar", headers=bob).content
    )


def test_a_missing_file_on_disk_reports_absent_not_500(client: TestClient):
    """A row pointing at a deleted file must fall back, not crash."""
    headers = _auth(client, "gone@x.com")
    _upload(client, headers, _png())

    # Simulate the file disappearing underneath us (manual delete, restore, ...).
    for user_id in range(1, 50):
        avatar_service.delete_avatar(user_id)

    assert client.get("/api/users/me/avatar", headers=headers).status_code == 404
