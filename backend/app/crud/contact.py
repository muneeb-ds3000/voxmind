"""Data-access layer for contact messages (brief §12.2)."""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.models.contact_message import ContactMessage
from app.schemas.contact import ContactCreate


def create(db: Session, data: ContactCreate) -> ContactMessage:
    """Store a submission. The honeypot field is deliberately not persisted."""
    message = ContactMessage(
        name=data.name,
        email=str(data.email),
        subject=data.subject,
        message=data.message,
    )
    db.add(message)
    db.commit()
    db.refresh(message)
    return message
