"""Declarative base for all ORM models.

Models import ``Base`` from here. Alembic imports it (and the models package)
so its ``target_metadata`` sees every table for autogeneration.
"""

from __future__ import annotations

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Base class for SQLAlchemy 2.0 declarative models."""

    pass
