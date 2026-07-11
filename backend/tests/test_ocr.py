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
from app.core.tiers.tier import Tier
from app.db.base import Base
from app.models.enums import ExtractionMethod, ProcessingStatus
from app.models.processed_content import ProcessedContent
from app.services.models import ollama_client, runtime
from app.services.ocr import engines, ocr_service, quality
from app.services.ocr.engines import OCREngine, OCRResult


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

    monkeypatch.setattr(ollama_client, "ensure_ready", _fail)
    monkeypatch.setattr(ollama_client, "generate_with_image", _fail)

    result = ocr_service.run_ocr([image], Tier.A)
    assert result.text == good.text
    assert result.engine == "paddleocr"


def test_tier_a_weak_prepass_falls_back_to_gemma(monkeypatch, image):
    weak = OCRResult(text="a", avg_confidence=10.0, engine="paddleocr")
    monkeypatch.setattr(engines, "get_engine", lambda e: FakeEngine(weak))
    monkeypatch.setattr(ollama_client, "ensure_ready", lambda *a, **k: None)
    monkeypatch.setattr(
        ollama_client,
        "generate_with_image",
        lambda model, prompt, path, host=None: "Recovered VLM transcription of the sign.",
    )

    result = ocr_service.run_ocr([image], Tier.A)
    assert "Recovered VLM transcription" in result.text
    assert result.engine == "gemma-ocr-fallback"
