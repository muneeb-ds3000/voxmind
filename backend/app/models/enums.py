"""Enumerations shared across the processing pipeline.

These are plain ``str`` enums so the value stored in the database and the value
serialized in API responses are identical, human-readable strings — which keeps
the schema Postgres-portable (a native ENUM there, a VARCHAR + CHECK on SQLite)
and makes records readable when inspecting the DB directly.

``ProcessingStatus`` is the **full pipeline lifecycle**, shared by every module.
The Document Input module only ever drives the prefix:

    UPLOADED -> EXTRACTING -> {EXTRACTED | PENDING_OCR | FAILED}

The remaining states (SUMMARIZING, GENERATING_AUDIO, COMPLETED) are owned by the
later Text Understanding / Audio modules — matching the FYP state-transition
diagram (§4.8) up to the "extracted/understood" point.
"""

from __future__ import annotations

import enum


class FileType(str, enum.Enum):
    """Concrete uploaded-file type, after signature detection (Impl. Ref. §4)."""

    # Digital documents (text extracted directly in this module).
    PDF = "PDF"
    DOCX = "DOCX"
    TXT = "TXT"
    EPUB = "EPUB"
    PPTX = "PPTX"
    DOC = "DOC"          # legacy binary -> LibreOffice shim -> DOCX
    PPT = "PPT"          # legacy binary -> LibreOffice shim -> PPTX
    RTF = "RTF"
    MARKDOWN = "MARKDOWN"

    # Image-based content (detected here, OCR'd later by the Image module).
    JPG = "JPG"
    PNG = "PNG"
    TIFF = "TIFF"
    HEIC = "HEIC"        # HEIC/HEIF -> pillow-heif shim -> PNG
    WEBP = "WEBP"


class FileCategory(str, enum.Enum):
    """Routing category. PDF starts as DOCUMENT and may be reclassified to
    SCANNED_PDF during extraction when its text yield is too low."""

    DOCUMENT = "DOCUMENT"
    IMAGE = "IMAGE"
    SCANNED_PDF = "SCANNED_PDF"


class ProcessingStatus(str, enum.Enum):
    """Full pipeline lifecycle (shared across all five modules)."""

    UPLOADED = "UPLOADED"
    EXTRACTING = "EXTRACTING"
    EXTRACTED = "EXTRACTED"
    PENDING_OCR = "PENDING_OCR"
    # --- owned by later modules; never set by Document Input ---
    SUMMARIZING = "SUMMARIZING"
    GENERATING_AUDIO = "GENERATING_AUDIO"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


class OutputMode(str, enum.Enum):
    """Which of the three user-selectable output modes a generated audio speaks
    (Impl. Ref. §3.4 / §10.2 — the ``OutputModeController``).

    Values are the lowercase strings the API accepts in the ``POST /{id}/audio``
    body (``{"mode": "full_text" | "summarize" | "explain"}``) and are stored
    verbatim in ``generated_audio.output_mode`` (Postgres-portable VARCHAR/ENUM).

      * FULL_TEXT — the complete extracted/understood content, read verbatim.
      * SUMMARIZE — the condensed summary (all tiers).
      * EXPLAIN   — the plain-language explanation (Tiers A/B only; Tier C is
                    rejected, since it has no instruction-following LLM — §8.4).
    """

    FULL_TEXT = "full_text"
    SUMMARIZE = "summarize"
    EXPLAIN = "explain"


class OtpPurpose(str, enum.Enum):
    """Which flow a one-time code was issued for (frontend brief §7.3).

    The scope is deliberately closed: exactly three flows, no login OTP and no
    2FA (brief §7.0 Q13). Binding a code to its purpose means a code mailed for
    a password reset can never be replayed to verify an email, or vice versa.
    """

    SIGNUP_VERIFY = "SIGNUP_VERIFY"
    PASSWORD_RESET = "PASSWORD_RESET"
    PASSWORD_CHANGE = "PASSWORD_CHANGE"


class ExtractionMethod(str, enum.Enum):
    """How a record's ``extracted_text`` was produced (Image Understanding).

    All of OCR text, image descriptions, and the Tier-C sentinel converge into
    the single ``extracted_text`` column; this enum records *which* path filled
    it so downstream modules and the UI can tell them apart.

      * DOCUMENT_PARSE   — digital-document text (Document Input; may stay NULL
                           on existing rows — setting it there is optional).
      * OCR              — text read from an image / scanned PDF by an OCR engine.
      * IMAGE_DESCRIPTION— a VLM description of a text-less image (Tiers A/B).
      * NONE             — no text/description produced (e.g. Tier-C sentinel).
    """

    DOCUMENT_PARSE = "DOCUMENT_PARSE"
    OCR = "OCR"
    IMAGE_DESCRIPTION = "IMAGE_DESCRIPTION"
    NONE = "NONE"
