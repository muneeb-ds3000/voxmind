"""Pydantic schemas for the public Contact page (brief §5.4, §12.2).

Field bounds mirror the form's client-side validation exactly, so a message the
UI accepts is never rejected by the server for a different reason.
"""

from __future__ import annotations

from pydantic import BaseModel, EmailStr, Field, field_validator


class ContactCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    email: EmailStr
    subject: str | None = Field(default=None, max_length=120)
    message: str = Field(..., min_length=10, max_length=2000)

    # Honeypot. A real browser never fills a hidden field; a naive bot fills
    # every input it finds. Named plausibly so it reads as a genuine field in
    # the markup. Submissions that set it are dropped silently — telling a bot
    # it was caught only helps it adapt.
    website: str | None = Field(default=None, max_length=200)

    @field_validator("name", "message")
    @classmethod
    def _not_only_whitespace(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("This field cannot be empty.")
        return v.strip()

    @field_validator("subject")
    @classmethod
    def _blank_subject_is_none(cls, v: str | None) -> str | None:
        if v is None or not v.strip():
            return None
        return v.strip()


class ContactResponse(BaseModel):
    detail: str
