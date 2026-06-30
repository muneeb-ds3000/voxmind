"""User data-access layer (CRUD).

The only place that talks to the ORM for users. Routes call these functions;
they never write raw SQL or touch the session model directly
(layering rule: routes -> crud -> models).
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import hash_password, verify_password
from app.models.user import User
from app.schemas.user import UserCreate


def get_by_id(db: Session, user_id: int) -> User | None:
    """Fetch a user by primary key."""
    return db.get(User, user_id)


def get_by_email(db: Session, email: str) -> User | None:
    """Fetch a user by email (case-sensitive match on the stored value)."""
    return db.scalar(select(User).where(User.email == email))


def create(db: Session, data: UserCreate) -> User:
    """Create a new user, hashing the password. Assumes email is free.

    Callers must check ``get_by_email`` first to return a clean 409; the unique
    index is the final backstop.
    """
    user = User(
        name=data.name,
        email=str(data.email),
        hashed_password=hash_password(data.password),
        role="user",
        is_active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def authenticate(db: Session, email: str, password: str) -> User | None:
    """Return the user if email exists, is active, and the password matches."""
    user = get_by_email(db, email)
    if user is None:
        return None
    if not user.is_active:
        return None
    if not verify_password(password, user.hashed_password):
        return None
    return user


def update_name(db: Session, user: User, name: str) -> User:
    """Update a user's display name."""
    user.name = name
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def change_password(
    db: Session, user: User, current_password: str, new_password: str
) -> bool:
    """Verify the current password, then set the new one.

    Returns ``False`` (and changes nothing) if the current password is wrong.
    """
    if not verify_password(current_password, user.hashed_password):
        return False
    user.hashed_password = hash_password(new_password)
    db.add(user)
    db.commit()
    return True
