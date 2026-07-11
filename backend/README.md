# VoxMind — Backend (Authentication & User Management)

The first module of **VoxMind** (FYP-F25-04): a fully **offline, local-first** app that
turns documents and images into audio. This service is the Authentication & User
Management module — backend only.

> **Zero network calls.** This module never contacts the internet. No email
> verification, no email-based password reset, no external services, no telemetry.
> Authentication runs 100% locally. See `voxmind_auth_brief.md` and the
> Implementation Reference (§5.1–5.8).

## Requirements

> **This project requires Python 3.12.** It is pinned in `.python-version`.
> Newer runtimes (e.g. 3.14) are **not** supported: several ML libraries used by
> later modules — notably **PaddlePaddle/PaddleOCR** — do not yet publish wheels
> for them. Create the virtual environment with Python 3.12 specifically.

## Tech stack

- **FastAPI** (**Python 3.12**) + **Uvicorn**
- **SQLAlchemy 2.0** ORM, **Alembic** migrations
- **SQLite** now, schema kept **Postgres-portable** (change only `DATABASE_URL`)
- **JWT** (PyJWT) over the OAuth2 password flow, **bcrypt** password hashing

## Layering rule

`routes → crud → models`. Pydantic `schemas` define request/response shapes;
shared dependencies live in `app/api/deps.py`. **Routes never write raw SQL.**

```
backend/
└── app/
    ├── core/      config.py, security.py
    ├── db/        base.py, session.py
    ├── models/    user.py
    ├── schemas/   user.py, token.py
    ├── crud/      user.py
    ├── api/       deps.py, routes/auth.py, routes/users.py
    └── main.py
```

## Setup

```bash
cd backend
# Must be Python 3.12 (see Requirements above)
py -3.12 -m venv .venv          # Windows
# python3.12 -m venv .venv      # Unix
# Windows:  .venv\Scripts\activate
# Unix:     source .venv/bin/activate
python --version                # should print Python 3.12.x
pip install -r requirements.txt

# Configure the environment (the app refuses to start without SECRET_KEY)
cp .env.example .env
python -c "import secrets; print(secrets.token_urlsafe(32))"   # paste into SECRET_KEY

# Create the database schema
alembic upgrade head

# Run
uvicorn app.main:app --reload
```

Open the interactive API docs at <http://localhost:8000/docs> and use the
**Authorize** button (OAuth2 password flow) to test protected endpoints.

## Endpoints

| Method | Path                              | Purpose                                  |
|--------|-----------------------------------|------------------------------------------|
| POST   | `/api/auth/signup`                | Create a user (409 if email exists)      |
| POST   | `/api/auth/login`                 | OAuth2 form login → JWT access token     |
| POST   | `/api/auth/logout`                | No-op acknowledgement (client discards)  |
| GET    | `/api/auth/me`                    | Current authenticated user               |
| GET    | `/api/users/me`                   | View own profile                         |
| PATCH  | `/api/users/me`                   | Update own name                          |
| POST   | `/api/users/me/change-password`   | Verify current password, then set new    |
| GET    | `/health`                         | Service check                            |

## Tests

```bash
pytest
```

Smoke tests use an isolated in-memory SQLite DB and cover signup, login + `/me`,
wrong password (401), duplicate email (409), and protected route without a token (401).
