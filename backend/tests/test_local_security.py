"""Tests for 100% local desktop security: config, recovery key, and direct password reset."""

from __future__ import annotations

from sqlalchemy import inspect

from app.core.config import settings
from app.models.user import User
from app.core.security import (
    generate_recovery_key,
    hash_recovery_key,
    normalize_recovery_key,
    verify_recovery_key,
)


def test_recovery_key_normalization_and_verification() -> None:
    key = generate_recovery_key()
    assert key.startswith("VOX-")
    assert len(key.split("-")) == 5

    hashed = hash_recovery_key(key)
    assert hashed != key
    assert verify_recovery_key(key, hashed) is True
    assert verify_recovery_key(normalize_recovery_key(key).lower(), hashed) is True
    assert verify_recovery_key("VOX-0000-0000-0000-0000", hashed) is False


def test_auth_config_and_local_recovery_lifecycle(client, monkeypatch) -> None:
    monkeypatch.setattr(settings, "AUTH_OTP_ENABLED", False)
    monkeypatch.setenv("VOXMIND_DESKTOP_MODE", "1")

    cfg_res = client.get("/api/auth/config")
    assert cfg_res.status_code == 200
    assert cfg_res.json() == {
        "otp_enabled": False,
        "recovery_key_enabled": True,
        "desktop_mode": True,
    }

    signup_res = client.post(
        "/api/auth/signup",
        json={
            "name": "Local User",
            "email": "local@example.com",
            "password": "password123",
        },
    )
    assert signup_res.status_code == 202
    signup_body = signup_res.json()
    assert signup_body["otp_required"] is False
    initial_key = signup_body["recovery_key"]
    assert isinstance(initial_key, str) and initial_key.startswith("VOX-")

    login_res = client.post(
        "/api/auth/login",
        data={"username": "local@example.com", "password": "password123"},
    )
    assert login_res.status_code == 200
    token1 = login_res.json()["access_token"]
    headers1 = {"Authorization": f"Bearer {token1}"}

    me_res = client.get("/api/auth/me", headers=headers1)
    assert me_res.status_code == 200
    assert me_res.json()["has_recovery_key"] is True

    # Direct password change succeeds without OTP code when AUTH_OTP_ENABLED=False.
    chg_res = client.post(
        "/api/users/me/change-password",
        json={"current_password": "password123", "new_password": "newpassword123"},
        headers=headers1,
    )
    assert chg_res.status_code == 200

    # Old session token is invalidated by token_version bump.
    assert client.get("/api/auth/me", headers=headers1).status_code == 401

    login_res2 = client.post(
        "/api/auth/login",
        data={"username": "local@example.com", "password": "newpassword123"},
    )
    assert login_res2.status_code == 200
    token2 = login_res2.json()["access_token"]
    headers2 = {"Authorization": f"Bearer {token2}"}

    # Rotate recovery key requires valid current password.
    bad_rot = client.post(
        "/api/users/me/recovery-key",
        json={"current_password": "wrongpassword"},
        headers=headers2,
    )
    assert bad_rot.status_code == 400

    rot_res = client.post(
        "/api/users/me/recovery-key",
        json={"current_password": "newpassword123"},
        headers=headers2,
    )
    assert rot_res.status_code == 200
    rotated_key = rot_res.json()["recovery_key"]
    assert rotated_key != initial_key

    # Old recovery key no longer works.
    stale_reset = client.post(
        "/api/auth/reset-password-recovery",
        json={
            "email": "local@example.com",
            "recovery_key": initial_key,
            "new_password": "resetpassword123",
        },
    )
    assert stale_reset.status_code == 400

    # New recovery key works even with hyphens stripped / lowercase.
    raw_no_hyphens = rotated_key.replace("-", "").lower()
    ok_reset = client.post(
        "/api/auth/reset-password-recovery",
        json={
            "email": "local@example.com",
            "recovery_key": raw_no_hyphens,
            "new_password": "resetpassword123",
        },
    )
    assert ok_reset.status_code == 200
    post_reset_key = ok_reset.json()["new_recovery_key"]
    assert post_reset_key != rotated_key

    # Token issued before recovery reset is now invalid, and new password logs in.
    assert client.get("/api/auth/me", headers=headers2).status_code == 401
    final_login = client.post(
        "/api/auth/login",
        data={"username": "local@example.com", "password": "resetpassword123"},
    )
    assert final_login.status_code == 200


def test_user_model_and_alembic_include_recovery_key_hash(tmp_path, monkeypatch) -> None:
    assert "recovery_key_hash" in {c.name for c in User.__table__.columns}
    # Verify latest Alembic migration adds recovery_key_hash idempotently.
    from pathlib import Path
    from alembic import command as alembic_command
    from alembic.config import Config as AlembicConfig
    from sqlalchemy import create_engine

    db_file = tmp_path / "alembic_check.db"
    db_url = f"sqlite:///{db_file.as_posix()}"
    monkeypatch.setenv("DATABASE_URL", db_url)
    monkeypatch.setattr(settings, "DATABASE_URL", db_url)
    cfg = AlembicConfig(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    cfg.set_main_option("sqlalchemy.url", db_url)
    alembic_command.upgrade(cfg, "head")
    engine = create_engine(db_url)
    cols = {c["name"] for c in inspect(engine).get_columns("users")}
    engine.dispose()
    assert "recovery_key_hash" in cols
