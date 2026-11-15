"""Tests for Phase 3: the DB columns, OCR quality check, and OCR service.

All unit tests run WITHOUT the OCR/model stack: engines are injected as fakes and
the Ollama client is monkeypatched. The runtime is forced strictly-sequential so
behaviour is deterministic regardless of the host machine's tier.
"""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401  (registers tables on Base.metadata)
from app.core.config import settings
from app.core.tiers.tier import Tier
from app.db.base import Base
from app.models.enums import (
    ExtractionMethod,
    FileCategory,
    FileType,
    ProcessingStatus,
)
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.models.user import User
from app.services.models import ollama_client, runtime
from app.services.ocr import engines, ocr_service, quality
from app.services.ocr.engines import OCREngine, OCRResult


def _seed_parent(db) -> None:
    """A user and an UploadedFile with id 1, so a child row has a real parent.

    Needed because foreign keys are now enforced on SQLite (db/session.py).
    Before that, a ProcessedContent could point at an UploadedFile that had
    never existed and the database would accept it.
    """
    db.add(User(name="T", email="t@example.com", hashed_password="x"))
    db.flush()
    db.add(
        UploadedFile(
            id=1,
            user_id=1,
            original_filename="doc.pdf",
            stored_path="uploads/1/1/original.pdf",
            file_type=FileType.PDF,
            category=FileCategory.DOCUMENT,
            mime_type="application/pdf",
            size_bytes=10,
        )
    )
    db.flush()


# --------------------------------------------------------------------------- #
# DB: the two additive ProcessedContent columns
# --------------------------------------------------------------------------- #
def test_processed_content_new_columns_default_and_roundtrip():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, expire_on_commit=False)
    try:
        with Session() as db:
            _seed_parent(db)
            pc = ProcessedContent(
                uploaded_file_id=1, status=ProcessingStatus.UPLOADED
            )
            db.add(pc)
            db.commit()
            db.refresh(pc)
            # Defaults for a freshly-created row.
            assert pc.extraction_method is None
            assert pc.embedded_images_described is False

            # The enum column round-trips.
            pc.extraction_method = ExtractionMethod.OCR
            pc.embedded_images_described = True
            db.commit()
            db.refresh(pc)
            assert pc.extraction_method is ExtractionMethod.OCR
            assert pc.embedded_images_described is True
    finally:
        Base.metadata.drop_all(bind=engine)
        engine.dispose()


# --------------------------------------------------------------------------- #
# Quality check (FR-08)
# --------------------------------------------------------------------------- #
def test_quality_clean_sentence_is_useful():
    result = OCRResult(
        text="The quick brown fox jumps over the lazy dog.", avg_confidence=92.0
    )
    useful, reason = quality.is_useful_text(result)
    assert useful is True
    assert reason == "ok"


def test_quality_empty_text_not_useful():
    useful, reason = quality.is_useful_text(OCRResult(text="   "))
    assert useful is False
    assert "characters" in reason


def test_quality_single_chars_not_useful():
    useful, reason = quality.is_useful_text(OCRResult(text="a b"))
    assert useful is False
    assert "characters" in reason  # 3 chars < OCR_MIN_CHARS


def test_quality_too_few_words_not_useful():
    # One long token clears the char gate but fails the word gate.
    useful, reason = quality.is_useful_text(OCRResult(text="abcdefghijklmnopqrst"))
    assert useful is False
    assert "words" in reason


def test_quality_gibberish_low_alnum_ratio_not_useful():
    useful, reason = quality.is_useful_text(OCRResult(text="#### $$$$ %%%% &&&&"))
    assert useful is False
    assert "alphanumeric" in reason


def test_quality_low_confidence_not_useful():
    result = OCRResult(
        text="This sentence is perfectly readable here.", avg_confidence=30.0
    )
    useful, reason = quality.is_useful_text(result)
    assert useful is False
    assert "confidence" in reason


def test_quality_missing_confidence_skips_that_gate():
    result = OCRResult(
        text="This sentence is perfectly readable here.", avg_confidence=None
    )
    useful, reason = quality.is_useful_text(result)
    assert useful is True


# --------------------------------------------------------------------------- #
# OCR service: engine routing + Tier A pre-pass/fallback
# --------------------------------------------------------------------------- #
class FakeEngine(OCREngine):
    def __init__(self, result: OCRResult):
        self._result = result
        self.closed = False

    def recognize(self, image_paths):
        return self._result

    def close(self):
        self.closed = True


@pytest.fixture(autouse=True)
def _sequential_runtime(monkeypatch):
    """Force free-on-exit so fake engines aren't cached across tests."""
    monkeypatch.setattr(runtime, "should_keep_resident", lambda *a, **k: False)
    runtime.reset_runtime()
    yield
    runtime.reset_runtime()


@pytest.fixture()
def image(tmp_path):
    path = tmp_path / "img.png"
    path.write_bytes(b"\x89PNG fake image bytes")
    return path


def test_run_ocr_tier_c_returns_engine_text(monkeypatch, image):
    fake = FakeEngine(
        OCRResult(text="Readable text from Tesseract.", avg_confidence=88.0, engine="tesseract")
    )
    monkeypatch.setattr(engines, "get_engine", lambda e: fake)
    result = ocr_service.run_ocr([image], Tier.C)
    assert result.text == "Readable text from Tesseract."
    assert fake.closed is True  # freed on exit (strictly sequential)


def test_run_ocr_tier_b_returns_engine_text(monkeypatch, image):
    fake = FakeEngine(
        OCRResult(text="PaddleOCR read this line.", avg_confidence=90.0, engine="paddleocr")
    )
    monkeypatch.setattr(engines, "get_engine", lambda e: fake)
    # Tier B has no Gemma fallback — the Ollama client must never be touched.
    monkeypatch.setattr(
        ollama_client, "generate_with_image",
        lambda *a, **k: pytest.fail("Gemma must not run on Tier B"),
    )
    result = ocr_service.run_ocr([image], Tier.B)
    assert result.text == "PaddleOCR read this line."


def test_tier_a_useful_prepass_skips_gemma(monkeypatch, image):
    good = OCRResult(
        text="This is a clean, readable sentence from OCR.",
        avg_confidence=95.0,
        engine="paddleocr",
    )
    monkeypatch.setattr(engines, "get_engine", lambda e: FakeEngine(good))

    def _fail(*a, **k):
        pytest.fail("Gemma fallback must not run when the pre-pass is useful")

    monkeypatch.setattr(ollama_client, "require_ready", _fail)
    monkeypatch.setattr(ollama_client, "generate_with_image", _fail)

    result = ocr_service.run_ocr([image], Tier.A)
    assert result.text == good.text
    assert result.engine == "paddleocr"


def test_tier_a_weak_prepass_falls_back_to_gemma(monkeypatch, image):
    weak = OCRResult(text="a", avg_confidence=10.0, engine="paddleocr")
    monkeypatch.setattr(engines, "get_engine", lambda e: FakeEngine(weak))
    monkeypatch.setattr(ollama_client, "require_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client,
        "generate_with_image",
        lambda model, prompt, path, host=None: "Recovered VLM transcription of the sign.",
    )

    result = ocr_service.run_ocr([image], Tier.A)
    assert "Recovered VLM transcription" in result.text
    assert result.engine == "gemma-ocr-fallback"


# --------------------------------------------------------------------------- #
# OCR language scope (§12.7) — English-only in v1, but configurable
# --------------------------------------------------------------------------- #
def test_tesseract_engine_uses_configured_language(monkeypatch):
    """The engine must pass OCR_LANG through, not a hardcoded "eng"."""
    from app.services.ocr.engines.tesseract import TesseractEngine

    monkeypatch.setattr(settings, "OCR_LANG", "fra")
    assert TesseractEngine()._lang == "fra"
    # An explicit argument still wins (the seam tests/callers can use).
    assert TesseractEngine(lang="deu")._lang == "deu"


def test_tesseract_engine_defaults_to_english():
    from app.services.ocr.engines.tesseract import TesseractEngine

    assert TesseractEngine()._lang == "eng"


@pytest.mark.parametrize(
    ("ocr_lang", "expected"),
    [
        ("eng", "en"),        # the v1 default
        ("fra", "fr"),
        ("chi_sim", "ch"),
        ("eng+fra", "en"),    # Paddle takes one language; the first wins
        ("klingon", "en"),    # unknown -> English rather than a code Paddle rejects
        ("", "en"),
    ],
)
def test_paddle_language_code_mapping(ocr_lang, expected):
    """Tesseract ISO 639-2 codes map to PaddleOCR's own short codes."""
    from app.services.ocr.engines.paddle import _paddle_lang

    assert _paddle_lang(ocr_lang) == expected


# --------------------------------------------------------------------------- #
# Known interaction (§12.7): equation-dense OCR fails the alnum-ratio gate.
# This is ACCIDENTAL honest behaviour, not designed — pinned here so a future
# change to the quality thresholds surfaces it deliberately instead of silently.
# --------------------------------------------------------------------------- #
def test_equation_dense_ocr_text_fails_the_quality_gate():
    equation = OCRResult(
        text="∫₀^∞ e^{-x²} dx = √π/2  ⇒  Σ(a_i) ≤ Δ ± ε",
        avg_confidence=95.0,      # the engine is confident — it read it correctly
        engine="tesseract",
    )
    useful, reason = quality.is_useful_text(equation)
    # Correctly-read math is still rejected as "not meaningful text": on Tiers A/B
    # this routes to VLM description, on Tier C to the no-readable-text sentinel.
    assert useful is False
    assert "alphanumeric" in reason


# --------------------------------------------------------------------------- #
# Page progress for scanned PDFs
# --------------------------------------------------------------------------- #
def test_ocr_reports_progress_per_page(monkeypatch, tmp_path):
    """A long scan must not sit behind an indeterminate bar for minutes.

    OCR runs at roughly three seconds a page, so a forty page document spent two
    minutes looking indistinguishable from a hung job. Pages are countable, so
    they are counted.
    """
    from app.services import job_progress

    seen: list[tuple[int, int]] = []

    class _PerPage:
        name = "fake"

        def recognize(self, paths):
            # One page at a time is the whole point — record what progress says.
            p = job_progress.get(99)
            if p is not None:
                seen.append((p.current, p.total))
            return OCRResult(text=f"page {len(seen)}", avg_confidence=90.0, engine="fake")

        def close(self):
            pass

    monkeypatch.setattr(engines, "get_engine", lambda kind: _PerPage())
    monkeypatch.setattr(settings, "TIER_OVERRIDE", "C")

    pages = []
    for i in range(4):
        p = tmp_path / f"page{i}.png"
        p.write_bytes(b"x")
        pages.append(p)

    result = ocr_service.run_ocr(pages, Tier.C, progress_id=99)

    assert [c for c, _ in seen] == [0, 1, 2, 3]      # advanced once per page
    assert {t for _, t in seen} == {4}               # against the real page count
    assert result.text.count("page") == 4            # every page's text kept
    assert result.avg_confidence == 90.0             # confidence merged, not lost
    job_progress.clear(99)


def test_ocr_without_progress_id_batches_as_before(monkeypatch, tmp_path):
    """The no-progress path must not change: one call with every page."""
    calls: list[int] = []

    class _Batch:
        name = "fake"

        def recognize(self, paths):
            calls.append(len(paths))
            return OCRResult(text="all", avg_confidence=None, engine="fake")

        def close(self):
            pass

    monkeypatch.setattr(engines, "get_engine", lambda kind: _Batch())
    pages = []
    for i in range(3):
        p = tmp_path / f"p{i}.png"
        p.write_bytes(b"x")
        pages.append(p)

    ocr_service.run_ocr(pages, Tier.C)
    assert calls == [3]      # one batched call, not three


def test_real_rapidocr_engine_smoke(tmp_path):
    """End-to-end smoke check on bundled PP-OCRv4 weights when rapidocr_onnxruntime is present."""
    import importlib.util

    if importlib.util.find_spec("rapidocr_onnxruntime") is None:
        pytest.skip("rapidocr-onnxruntime not installed")

    import fitz

    # Render a clean synthetic scanned page image via PyMuPDF
    doc = fitz.open()
    page = doc.new_page(width=420, height=140)
    page.insert_text((36, 80), "VoxMind RapidOCR Verification", fontsize=22)
    pix = page.get_pixmap(dpi=150)
    img_path = tmp_path / "sample_scan.png"
    pix.save(str(img_path))
    doc.close()

    res = ocr_service.run_ocr([img_path], Tier.C)
    assert res.engine == "rapidocr"
    assert "voxmind" in res.text.lower()
    assert "rapidocr" in res.text.lower()
    assert res.avg_confidence is not None and res.avg_confidence > 50.0


def test_real_rapidocr_engine_reads_tight_edge_card_lines(tmp_path):
    """Quiet-zone border padding and tuned thresholds keep tight edge lines intact."""
    import importlib.util

    if importlib.util.find_spec("rapidocr_onnxruntime") is None:
        pytest.skip("rapidocr-onnxruntime not installed")

    from PIL import Image, ImageDraw

    img = Image.new("RGB", (620, 120), "white")
    draw = ImageDraw.Draw(img)
    # Place text near top/left edges (no outer padding in raw image)
    draw.text((4, 4), "Header Line Near Edge", fill="black")
    draw.text((4, 48), "1. Core Point One", fill="black")
    draw.text((4, 86), "2. Benefit: Clean Runtime Extension", fill="black")
    card_path = tmp_path / "tight_card.png"
    img.save(card_path)

    res = ocr_service.run_ocr([card_path], Tier.C)
    low = res.text.lower()
    assert "header line near edge" in low
    assert "core point one" in low
    assert "benefit" in low
