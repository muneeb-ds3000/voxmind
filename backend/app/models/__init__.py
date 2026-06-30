"""ORM models. Importing this package registers all tables on ``Base.metadata``."""

from app.models.user import User

__all__ = ["User"]
