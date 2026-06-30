"""Extraction subsystem for the Document Input module.

Maps to the documented class diagram (§10.2):
  * ``detector`` + ``pipeline`` -> FileProcessor (validate + detect + route)
  * ``extractors/*``            -> DocumentExtractor
  * ``ingest``                  -> the ingest conversion shims (Impl. Ref. §4.3)

This subsystem uses NO AI models and makes ZERO network calls — pure local
parsing. OCRProcessor / ImageUnderstandingProcessor are intentionally absent;
they belong to the later OCR/Image module.
"""
