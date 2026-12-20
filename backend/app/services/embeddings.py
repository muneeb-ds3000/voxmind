"""Lightweight local INT8 ONNX embeddings (all-MiniLM-L6-v2, ~23 MB) + RRF (A8).

Uses ``onnxruntime`` + ``numpy`` (already installed — zero new Python deps) and
a compact pure-Python WordPiece tokenizer. Chunk vectors are cached in SQLite
(``document_chunk_vectors``) as L2-normalized float16 blobs (768 bytes/chunk) so
repeated queries over a 100-page document run dense semantic search in <5 ms
and combine with Porter-BM25 via Reciprocal Rank Fusion (RRF).
"""

from __future__ import annotations

import gc
import importlib.util
import logging
import os
import re
import shutil
import threading
import unicodedata
from collections import OrderedDict
from pathlib import Path
from typing import Any, Sequence

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.job_checkpoint import DocumentChunkVector

logger = logging.getLogger(__name__)

_EMBED_ARTIFACT_NAMES = frozenset({"minilm-l6-int8", "minilm-l6-vocab"})
_EMBED_APPROX_MB = 24
_MAX_SEQ_LEN = 256
_LOCK = threading.RLock()
_SESSION: Any = None
_TOKENIZER: "WordPieceTokenizer | None" = None
_DOC_MATRIX_CACHE: "OrderedDict[tuple[int, str], tuple[list[int], Any]]" = OrderedDict()
_MAX_CACHED_DOCS = 24


def _weights_root() -> Path:
    return Path(settings.MODELS_DIR) / "weights"


def model_path() -> Path:
    name = Path(settings.EMBEDDING_ONNX_URL).name or "model_quantized.onnx"
    return _weights_root() / "minilm-l6-int8" / name


def vocab_path() -> Path:
    name = Path(settings.EMBEDDING_VOCAB_URL).name or "vocab.txt"
    return _weights_root() / "minilm-l6-vocab" / name


def is_runtime_available() -> bool:
    return importlib.util.find_spec("onnxruntime") is not None


def is_installed() -> bool:
    return is_runtime_available() and model_path().is_file() and vocab_path().is_file()


def evict_session() -> int:
    global _SESSION, _TOKENIZER
    with _LOCK:
        was = 1 if _SESSION is not None else 0
        _SESSION = None
        _TOKENIZER = None
        _DOC_MATRIX_CACHE.clear()
    if was:
        gc.collect()
    return was


def delete_weights() -> dict[str, Any]:
    evict_session()
    for sub in ("minilm-l6-int8", "minilm-l6-vocab"):
        d = _weights_root() / sub
        if d.is_dir():
            shutil.rmtree(d, ignore_errors=True)
    return status_dict()


def status_dict() -> dict[str, Any]:
    from app.services.provisioning import provisioner

    return {
        "model_id": settings.EMBEDDING_MODEL_ID,
        "runtime_available": is_runtime_available(),
        "installed": is_installed(),
        "downloading": provisioner.is_running_for(_EMBED_ARTIFACT_NAMES),
        "approx_size_mb": _EMBED_APPROX_MB,
    }


class WordPieceTokenizer:
    """Zero-dependency BERT/MiniLM uncased WordPiece tokenizer (~60 lines)."""

    def __init__(self, vocab_file: Path) -> None:
        self.vocab: dict[str, int] = {}
        with vocab_file.open("r", encoding="utf-8") as fh:
            for idx, line in enumerate(fh):
                tok = line.rstrip("\r\n")
                if tok:
                    self.vocab[tok] = idx
        self.cls_id = self.vocab.get("[CLS]", 101)
        self.sep_id = self.vocab.get("[SEP]", 102)
        self.unk_id = self.vocab.get("[UNK]", 100)
        self.pad_id = self.vocab.get("[PAD]", 0)
        self._wp_cache: dict[str, list[int]] = {}

    def _basic_tokenize(self, text: str) -> list[str]:
        norm = unicodedata.normalize("NFD", (text or "").lower())
        stripped = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")
        return re.findall(r"[a-z0-9]+|[^\s\w]", stripped)

    def _wordpiece(self, token: str) -> list[int]:
        cached = self._wp_cache.get(token)
        if cached is not None:
            return cached
        if token in self.vocab:
            res = [self.vocab[token]]
        elif len(token) > 100:
            res = [self.unk_id]
        else:
            ids: list[int] = []
            start = 0
            n = len(token)
            while start < n:
                end = n
                found: int | None = None
                while start < end:
                    sub = token[start:end] if start == 0 else "##" + token[start:end]
                    if sub in self.vocab:
                        found = self.vocab[sub]
                        break
                    end -= 1
                if found is None:
                    ids = [self.unk_id]
                    break
                ids.append(found)
                start = end
            res = ids
        if len(self._wp_cache) >= 8192:
            self._wp_cache.clear()
        self._wp_cache[token] = res
        return res

    def encode_batch(
        self, texts: Sequence[str], max_len: int = _MAX_SEQ_LEN
    ) -> tuple[list[list[int]], list[list[int]]]:
        encoded: list[list[int]] = []
        for t in texts:
            toks = [self.cls_id]
            for word in self._basic_tokenize(t):
                toks.extend(self._wordpiece(word))
                if len(toks) >= max_len - 1:
                    break
            toks = toks[: max_len - 1]
            toks.append(self.sep_id)
            encoded.append(toks)

        pad_to = max((len(x) for x in encoded), default=2)
        input_ids: list[list[int]] = []
        attn_mask: list[list[int]] = []
        for row in encoded:
            pad_n = pad_to - len(row)
            input_ids.append(row + [self.pad_id] * pad_n)
            attn_mask.append([1] * len(row) + [0] * pad_n)
        return input_ids, attn_mask


def _get_session_and_tokenizer() -> tuple[Any, WordPieceTokenizer]:
    global _SESSION, _TOKENIZER
    with _LOCK:
        if _SESSION is not None and _TOKENIZER is not None:
            return _SESSION, _TOKENIZER
        import onnxruntime as ort  # type: ignore[import-not-found]

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = max(1, min(4, os.cpu_count() or 2))
        _SESSION = ort.InferenceSession(
            str(model_path()),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        _TOKENIZER = WordPieceTokenizer(vocab_path())
        return _SESSION, _TOKENIZER


def embed_texts(texts: Sequence[str], *, batch_size: int = 16):
    """Return L2-normalized float32 embeddings ``(N, D)`` using local INT8 ONNX MiniLM."""
    import numpy as np

    if not texts:
        return np.zeros((0, 384), dtype=np.float32)

    sess, tok = _get_session_and_tokenizer()
    input_names = {i.name for i in sess.get_inputs()}
    batches: list[Any] = []
    for start in range(0, len(texts), batch_size):
        slice_texts = list(texts[start : start + batch_size])
        ids, mask = tok.encode_batch(slice_texts)
        arr_ids = np.array(ids, dtype=np.int64)
        arr_mask = np.array(mask, dtype=np.int64)
        feed: dict[str, Any] = {
            "input_ids": arr_ids,
            "attention_mask": arr_mask,
        }
        if "token_type_ids" in input_names:
            feed["token_type_ids"] = np.zeros_like(arr_ids, dtype=np.int64)
        hidden = np.asarray(sess.run(None, feed)[0], dtype=np.float32)
        # Mean pooling with attention mask
        mask_f = arr_mask[:, :, None].astype(np.float32)
        pooled = (hidden * mask_f).sum(axis=1) / np.maximum(mask_f.sum(axis=1), 1e-9)
        norms = np.linalg.norm(pooled, axis=1, keepdims=True)
        normed = pooled / np.maximum(norms, 1e-9)
        batches.append(normed.astype(np.float32))
    return np.vstack(batches) if batches else np.zeros((0, 384), dtype=np.float32)


def clear_document_vectors(db: Session | None, file_id: int) -> None:
    fid = int(file_id)
    with _LOCK:
        for k in [k for k in _DOC_MATRIX_CACHE if k[0] == fid]:
            _DOC_MATRIX_CACHE.pop(k, None)
    if db is None:
        return
    try:
        db.execute(
            delete(DocumentChunkVector).where(DocumentChunkVector.file_id == fid)
        )
    except Exception:
        pass


def ensure_document_vectors(
    db: Session | None,
    file_id: int | None,
    chunks: Sequence[Any],
    *,
    user_id: int = 0,
    commit: bool = True,
) -> dict[int, Any]:
    """Load or lazily compute & cache float32 unit vectors keyed by ``chunk_index``."""
    import numpy as np

    if not chunks or not is_installed():
        return {}

    model_id = settings.EMBEDDING_MODEL_ID
    vectors: dict[int, Any] = {}

    if db is not None and file_id is not None:
        try:
            rows = db.execute(
                select(
                    DocumentChunkVector.chunk_index,
                    DocumentChunkVector.dim,
                    DocumentChunkVector.vector_blob,
                ).where(
                    DocumentChunkVector.file_id == int(file_id),
                    DocumentChunkVector.model_id == model_id,
                )
            ).all()
            for idx, dim, blob in rows:
                arr = np.frombuffer(blob, dtype=np.float16).astype(np.float32)
                if arr.size == int(dim):
                    vectors[int(idx)] = arr
        except Exception as exc:
            logger.debug("Vector cache read skipped for file %s: %s", file_id, exc)

    missing = [c for c in chunks if c.chunk_index not in vectors]
    if missing:
        texts = [f"{c.heading}\n{c.content}"[:1500] for c in missing]
        embs = embed_texts(texts)
        to_insert: list[DocumentChunkVector] = []
        for c, vec in zip(missing, embs):
            vectors[c.chunk_index] = vec
            if db is not None and file_id is not None:
                to_insert.append(
                    DocumentChunkVector(
                        file_id=int(file_id),
                        user_id=int(user_id or 0),
                        chunk_index=int(c.chunk_index),
                        model_id=model_id,
                        dim=int(vec.size),
                        vector_blob=vec.astype(np.float16).tobytes(),
                    )
                )
        if to_insert and db is not None:
            try:
                db.add_all(to_insert)
                if commit:
                    db.commit()
            except Exception as exc:
                logger.debug("Vector cache write skipped for file %s: %s", file_id, exc)
                try:
                    db.rollback()
                except Exception:
                    pass
    return vectors


def _get_or_build_matrix(
    db: Session | None,
    file_id: int | None,
    chunks: Sequence[Any],
) -> tuple[list[int], Any] | None:
    """Return ``(chunk_indices, 2D float32 matrix)`` with an in-process LRU cache."""
    import numpy as np

    model_id = settings.EMBEDDING_MODEL_ID
    cache_key = (int(file_id), model_id) if file_id is not None else None
    expected_n = len(chunks)
    if cache_key is not None:
        with _LOCK:
            hit = _DOC_MATRIX_CACHE.get(cache_key)
            if hit is not None and len(hit[0]) == expected_n:
                _DOC_MATRIX_CACHE.move_to_end(cache_key)
                return hit

    vectors = ensure_document_vectors(db, file_id, chunks)
    if not vectors:
        return None
    ordered_ids = sorted(vectors.keys())
    matrix = np.vstack([vectors[idx] for idx in ordered_ids]).astype(np.float32, copy=False)
    entry = (ordered_ids, matrix)
    if cache_key is not None:
        with _LOCK:
            _DOC_MATRIX_CACHE[cache_key] = entry
            _DOC_MATRIX_CACHE.move_to_end(cache_key)
            while len(_DOC_MATRIX_CACHE) > _MAX_CACHED_DOCS:
                _DOC_MATRIX_CACHE.popitem(last=False)
    return entry


def dense_search_document(
    db: Session | None,
    *,
    file_id: int | None,
    chunks: Sequence[Any],
    question: str,
    top_k: int = 25,
) -> list[tuple[int, float]]:
    """Return top ``(chunk_index, cosine_similarity)`` hits via cached BLAS matrix dot."""
    if not chunks or not question.strip() or not is_installed():
        return []
    try:
        mat_entry = _get_or_build_matrix(db, file_id, chunks)
        if mat_entry is None:
            return []
        ordered_ids, matrix = mat_entry
        q_vec = embed_texts([question])[0]
        sims = matrix @ q_vec
        scored = [
            (ordered_ids[i], float(sim))
            for i, sim in enumerate(sims)
            if sim > 0.08
        ]
        scored.sort(key=lambda item: (-item[1], item[0]))
        return scored[:top_k]
    except Exception as exc:
        logger.debug("Dense embedding search skipped: %s", exc)
        return []


def reciprocal_rank_fusion(
    ranked_lists: Sequence[Sequence[int]],
    *,
    k: int = 60,
) -> dict[int, float]:
    """Fuse multiple ranked ID lists via Reciprocal Rank Fusion ``sum(1 / (k + rank))``."""
    fused: dict[int, float] = {}
    for ranking in ranked_lists:
        for rank, item_id in enumerate(ranking, start=1):
            fused[item_id] = fused.get(item_id, 0.0) + 1.0 / float(k + rank)
    return fused
