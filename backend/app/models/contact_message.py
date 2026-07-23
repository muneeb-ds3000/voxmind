"""ContactMessage ORM model — table ``contact_messages`` (brief §5.4, §12.2).

Submissions from the public Contact page. Stored locally, which is the honest
place for them: keeping them in the app's own database preserves the offline
posture rather than shipping every enquiry to a mail provider. Optional SMTP
forwarding may reuse the OTP configuration.

No admin UI is in scope — messages are read directly from the database.
"""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import DateTime, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class ContactMessage(Base):
    __tablename__ = "contact_messages"

    id: Mapped[int] = mapped_column(primary_key=True)

    name: Mapped[str] = mapped_column(String(80), nullable=False)
    email: Mapped[str] = mapped_column(String(255), nullable=False)
    subject: Mapped[str | None] = mapped_column(String(120), nullable=True)
    message: Mapped[str] = mapped_column(Text, nullable=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        server_default=func.now(),
    )

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"<ContactMessage id={self.id} email={self.email!r}>"
