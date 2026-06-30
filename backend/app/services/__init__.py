"""Service layer — business logic that keeps routes thin and crud DB-only.

Added by the Document Input module: ``storage`` (private per-user file storage)
and the ``extraction`` package (type detection, ingest shims, extractors, and
the BackgroundTask pipeline). Routes -> services -> crud/models.
"""
