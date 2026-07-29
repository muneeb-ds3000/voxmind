# VoxMind

**AI-Based Multimodal Content Understanding and Audio Generation System**

VoxMind turns documents and images into speech — locally. Upload a PDF, Word file,
slide deck, or a photo of a page; VoxMind extracts or understands the content,
optionally condenses or rephrases it, and reads it aloud in the browser.

The point is accessibility and audio-based learning: **listen instead of read.**

> Final Year Project **FYP-F25-04** · BSSE, The University of Lahore
> Muneeb Ahmad (70143280) · Khushbakht Khalid (70141514)
> Supervisor: Mr. Muhammad Rizwan Amin

---

## Core principles

**Fully offline.** Every AI stage — OCR, summarization, explanation, image
description, and text-to-speech — runs on your machine. No cloud AI APIs. After
installation, no internet connection is required for processing.

**Privacy by design.** Because nothing leaves the device, your documents stay
private — suitable for sensitive academic, personal, or professional material.

> **The one exception**, added at supervisor request: account email verification
> (signup, forgot-password, change-password) sends a six-digit code by email. It
> moves one email address and one code — **no document content, extracted text,
> summary, or audio ever leaves the device.** It can be disabled entirely
> (`AUTH_OTP_ENABLED=false`) or routed to a local log file instead of real mail
> (`OTP_DELIVERY=console`), so the app is fully demonstrable with no network.

**Adaptive to hardware.** A three-tier system picks models that fit the machine,
from high-end workstations down to 4 GB budget laptops.

**Honest about limits.** Where a tier genuinely cannot do something, VoxMind says
so plainly rather than producing a bad result quietly.

---

## The three tiers

| | **Tier A** (16 GB+) | **Tier B** (8 GB) | **Tier C** (4 GB) |
|---|---|---|---|
| OCR | PaddleOCR → Gemma 3 12B fallback | PaddleOCR | Tesseract 5 |
| Summarize | Gemma 3 12B | Gemma 3 4B | sumy (extractive) |
| Explain | Gemma 3 12B | Gemma 3 4B | **Not available** |
| Image description | Gemma 3 12B | Gemma 3 4B | **Not available** |
| Text-to-speech | Chatterbox (GPU) / Kokoro (CPU) | Kokoro-82M | Piper |

RAM decides the tier; GPU and CPU only affect speed. Models load **sequentially**
(load → run → free), so peak memory is the OS plus one model — which is what lets
the smallest tier work at all.

**Why Explain is unavailable on Tier C:** genuine plain-language rewriting needs an
instruction-following language model, which does not fit in 4 GB. Summarize still
works there via extractive sentence ranking. This limit is deliberate and final.

---

## Features

- **Upload & extract** — PDF, DOCX, TXT, EPUB, PPTX, RTF, Markdown, legacy DOC/PPT,
  and images (JPG, PNG, TIFF, HEIC/HEIF, WebP)
- **OCR with a quality check** — if OCR output isn't meaningful, the image is
  described instead (on tiers that can), rather than feeding garbage to a summarizer
- **Three output modes** — Full Text, Summarize, Explain (Summarize ≠ Explain:
  one condenses, the other rewrites in plain language)
- **Audio** — in-browser playback with seeking, plus download
- **History** — per-user, searchable, reverse-chronological
- **First-run setup** — detects your hardware and downloads only your tier's models

---

## Quick start

**Prerequisites**

| | |
|---|---|
| Python | **3.12** (not 3.13/3.14 — PaddleOCR has no wheels for them) |
| Node.js | 20+ |
| [Ollama](https://ollama.com) | for Gemma on Tiers A/B |
| Tesseract 5 | Tier C OCR ([UB-Mannheim build](https://github.com/UB-Mannheim/tesseract/wiki) on Windows) |
| LibreOffice | optional — only for legacy `.doc`/`.ppt` |

**Backend**

```bash
cd backend
py -3.12 -m venv .venv
.venv/Scripts/activate          # Windows  (Unix: source .venv/bin/activate)
pip install -r requirements.txt
cp .env.example .env            # then set SECRET_KEY — the app refuses to start without it
alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

**Frontend**

```bash
cd frontend
npm install
cp .env.example .env.local
npm run dev
```

Open **http://localhost:3000**. Keep the frontend on port 3000 — the backend's CORS
allowlist expects that origin.

**Dev launcher (Windows).** `run.ps1` wraps both services and makes the tier easy
to switch while testing:

```powershell
.\run.ps1            # auto-detect (what a real user gets)
.\run.ps1 A          # force Tier A
.\run.ps1 C          # force Tier C — see the honest degradation
.\run.ps1 A -Cpu     # Tier A on the CPU-only path (Kokoro instead of Chatterbox)
.\run.ps1 -Frontend  # the Next.js dev server
```

**Models.** Install your tier's engines and pull its models — the app reports exactly
what's missing and the command to fix it at `/app/system`. See
[`backend/README.md`](backend/README.md) for the per-tier install matrix.

---

## Documentation

| | |
|---|---|
| [`backend/README.md`](backend/README.md) | API surface, per-tier model install, tests |
| [`frontend/README.md`](frontend/README.md) | Screens, design system, state management |
| `docker-compose.yml` | Frontend container; backend runs on the host (it needs Ollama, the GPU, and system binaries) |

---

## Tech stack

**Backend** — FastAPI · SQLAlchemy 2.0 · Alembic · SQLite (Postgres-portable) ·
PyJWT · bcrypt · PyMuPDF · python-docx · python-pptx · ebooklib

**Frontend** — Next.js 16 (App Router) · TypeScript · Tailwind CSS v4 ·
TanStack Query · Zustand · React Hook Form + Zod

**Models** — Ollama (Gemma 3) · PaddleOCR · Tesseract · Chatterbox · Kokoro-82M · Piper

---

## Tests

```bash
cd backend && pytest          # 309 passed, 1 skipped
```

```bash
cd frontend && npm test       # 16 passed
```

The backend suite runs **without any AI models installed** — every engine sits behind
a mockable seam, so tests are fast and CI-friendly. Integration tests that need real
models skip themselves automatically when those models are absent.
