# VoxMind — Backend

FastAPI service for **VoxMind** (FYP-F25-04): a fully **offline, local-first** app
that turns documents and images into audio. See the [root README](../README.md) for
the project overview.

This service implements all six modules — Authentication, Document Input, Image
Understanding, Text Understanding, Audio Generation, and History Management — plus
the first-run model-provisioning flow.

> **The AI never phones home.** OCR, summarization, explanation, image description,
> and text-to-speech all run locally; the only network endpoint the processing
> pipeline ever touches is your **own** Ollama server on `localhost`.
>
> The single documented exception is **OTP email verification** (signup, forgot
> password, change password), added at supervisor request. It moves one email
> address and one six-digit code — never document content. Disable it entirely with
> `AUTH_OTP_ENABLED=false`, or write codes to a local log instead of sending mail
> with `OTP_DELIVERY=console`.

## Requirements

> **Python 3.12 is required** (pinned in `.python-version`). Newer runtimes are not
> supported: **PaddlePaddle/PaddleOCR** publish no wheels for 3.14. Create the
> virtual environment with 3.12 specifically.

## Tech stack

- **FastAPI** (Python 3.12) + **Uvicorn**
- **SQLAlchemy 2.0** ORM, **Alembic** migrations
- **SQLite** now, schema kept **Postgres-portable** (change only `DATABASE_URL`)
- **JWT** (PyJWT) over the OAuth2 password flow, **bcrypt** hashing
- **PyMuPDF / python-docx / python-pptx / ebooklib / striprtf** for extraction
- **FastAPI BackgroundTasks** for async processing (Celery+Redis is the documented
  scale-up path, deliberately not used in v1)

## Layering rule

`routes → crud → models`. Pydantic `schemas` define request/response shapes; shared
dependencies live in `app/api/deps.py`. **Routes never write raw SQL.**

```
backend/
└── app/
    ├── core/       config.py, security.py, tiers/ (hardware detection → tier)
    ├── db/         base.py, session.py
    ├── models/     user, uploaded_file, processed_content, generated_audio, …
    ├── schemas/    request/response shapes only
    ├── crud/       all database access
    ├── services/   extraction/, ocr/, image_understanding/, text_understanding/,
    │               audio/, models/ (engine registry + runtime), provisioning/
    ├── api/        deps.py, routes/
    └── main.py
```

Every AI engine sits behind a **mockable seam**, so the whole test suite runs with
no models installed.

## Setup

```bash
cd backend
py -3.12 -m venv .venv          # Windows   (Unix: python3.12 -m venv .venv)
.venv\Scripts\activate          # Unix: source .venv/bin/activate
python --version                # should print Python 3.12.x
pip install -r requirements.txt

# Configure (the app refuses to start without SECRET_KEY)
cp .env.example .env
python -c "import secrets; print(secrets.token_urlsafe(32))"   # paste into SECRET_KEY

alembic upgrade head
uvicorn app.main:app --reload
```

Interactive API docs: <http://localhost:8000/docs>.

## Installing the model stack

The app **downloads model weights** but deliberately **never runs pip or installs
system binaries for itself** — it reports them with the exact command instead. Check
readiness at `GET /api/system/setup` (or the `/app/system` screen).

Install only your tier's engines:

| Tier | Command |
|---|---|
| **A** | `pip install paddleocr paddlepaddle ollama chatterbox-tts kokoro soundfile` + `ollama pull gemma3:12b` |
| **B** | `pip install paddleocr paddlepaddle ollama kokoro soundfile` + `ollama pull gemma3:4b` |
| **C** | `pip install pytesseract piper-tts` + system **Tesseract 5** |

Tier C's summarizer additionally needs `punkt`; the exact working command is in
`registry.PUNKT_DOWNLOAD_COMMAND` and is surfaced in the readiness report.

> **Known conflict:** `paddlepaddle` pins `protobuf 3.20.2` while `onnxruntime`
> (Piper) needs `>=4.25.8`, so the Tier A/B and Tier C stacks cannot share one
> virtualenv. This never affects real users — a machine installs only its own
> tier — but testing all tiers on one box needs a second venv.

## Endpoints (34)

**Auth** — `POST /api/auth/{signup,login,logout,verify-email,resend-otp,forgot-password,reset-password}`, `GET /api/auth/me`

**Users** — `GET|PATCH /api/users/me`, `POST /api/users/me/change-password{,/request}`

**Files** — `POST /api/files/upload`, `GET /api/files`, `GET|DELETE /api/files/{id}`, `GET /api/files/{id}/status`

**Processing** — `POST /api/files/{id}/process` (OCR / image description),
`POST /api/files/{id}/summarize`, `POST /api/files/{id}/explain` (400 on Tier C)

**Audio** — `POST /api/files/{id}/audio`, `GET /api/files/{id}/audio` (Range-capable
stream), `GET /api/files/{id}/audio/download`, `GET /api/files/{id}/audio/info`

**History** — `GET /api/history`, `GET /api/history/{file_id}`

**System** — `GET /api/system/tier`, `GET /api/system/setup`,
`POST /api/system/setup/{select,download,cleanup}`, `GET /api/system/setup/progress`

**Public** — `POST /api/contact`, `GET /health`

All file/history/system routes are **owner-scoped**: another user's record returns
404, never 403, so existence is never leaked.

## Tests

```bash
pytest          # 309 passed, 1 skipped
```

Tests use an isolated in-memory SQLite database and run **without any AI models** —
engines are injected as fakes and the Ollama client is monkeypatched. Integration
tests that need real models skip themselves when those models are absent.

## Development overrides

| Variable | Effect |
|---|---|
| `TIER_OVERRIDE` | Force `A` / `B` / `C` instead of auto-detecting |
| `GPU_OVERRIDE` | Force the usable-GPU flag `on`/`off` — exercises Tier A's CPU-only voice fallback on a GPU machine |
| `AUTH_OTP_ENABLED` | `false` marks accounts verified instantly and skips the OTP screens |
| `OTP_DELIVERY` | `console` writes codes to `storage/otp_codes.log` instead of sending mail |
