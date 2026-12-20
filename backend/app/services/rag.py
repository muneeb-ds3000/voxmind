"""Local RAG via SQLite FTS5 BM25 (with portable Python BM25 fallback).

Replaces naive head-truncation (``doc_text[:max_chars]``) in single-document
and multi-document folder Copilot Q&A so answers can retrieve evidence from any
page of long documents while staying strictly within the model's context budget.
"""

from __future__ import annotations

import logging
import math
import re
import threading
import weakref
import zlib
from collections import Counter, OrderedDict
from dataclasses import dataclass
from typing import Any

from sqlalchemy import text as sql_text
from sqlalchemy.orm import Session

logger = logging.getLogger(__name__)

_CHUNK_TARGET_CHARS = 1200
_CHUNK_OVERLAP_CHARS = 150
_CACHE_LOCK = threading.RLock()
_CHUNK_CACHE: "OrderedDict[tuple[int, int, int | None, int, int], tuple[RagChunk, ...]]" = OrderedDict()
_MAX_CHUNK_CACHE = 24
_FTS_INITIALIZED_BINDS: "weakref.WeakSet[Any]" = weakref.WeakSet()
_HEADING_LINE_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
_PAGE_HINT_RE = re.compile(r"\b(?:Page|Slide)\s+(\d+)\b", re.IGNORECASE)
_TOKEN_RE = re.compile(r"[A-Za-z0-9_]+")

_STOP_WORDS = frozenset(
    {
        "a", "an", "and", "are", "as", "at", "be", "been", "being", "by", "can",
        "could", "did", "do", "does", "for", "from", "had", "has", "have", "he",
        "her", "here", "him", "his", "how", "i", "if", "in", "into", "is", "it",
        "its", "may", "might", "more", "most", "must", "no", "not", "of", "on",
        "or", "our", "out", "over", "said", "she", "should", "so", "some", "such",
        "than", "that", "the", "their", "them", "then", "there", "these", "they",
        "this", "those", "to", "too", "under", "up", "very", "was", "we", "were",
        "what", "when", "where", "which", "who", "why", "will", "with", "would",
        "you", "your",
    }
)


@dataclass(frozen=True)
class RagChunk:
    chunk_index: int
    page_hint: int | None
    heading: str
    content: str


def _light_stem(token: str) -> str:
    """Zero-dependency English inflection stemmer for Python BM25 & reranking."""
    w = token.lower()
    if len(w) <= 3:
        return w
    if w.endswith("ies") and len(w) > 4:
        return w[:-3] + "y"
    if w.endswith("ied") and len(w) > 4:
        return w[:-3] + "y"
    for suffix in ("ation", "ment", "ness", "ing", "ed", "es", "ly", "s"):
        if w.endswith(suffix) and len(w) - len(suffix) >= 3:
            stem = w[: -len(suffix)]
            # Collapse doubled trailing consonant (e.g. "wrapping" -> "wrapp" -> "wrap").
            if suffix in ("ing", "ed") and len(stem) >= 3 and stem[-1] == stem[-2]:
                stem = stem[:-1]
            return stem
    return w


def _tokenize(text: str) -> list[str]:
    tokens = [t.lower() for t in _TOKEN_RE.findall(text or "") if len(t) >= 2]
    filtered = [t for t in tokens if t not in _STOP_WORDS]
    return filtered or tokens


def _stemmed_tokens(text: str) -> list[str]:
    return [_light_stem(t) for t in _tokenize(text)]


def _char_trigrams(text: str) -> set[str]:
    norm = " ".join(_TOKEN_RE.findall((text or "").lower()))
    if len(norm) < 3:
        return {norm} if norm else set()
    return {norm[i : i + 3] for i in range(len(norm) - 2)}


def _query_bigrams(tokens: list[str]) -> set[tuple[str, str]]:
    if len(tokens) < 2:
        return set()
    return {(tokens[i], tokens[i + 1]) for i in range(len(tokens) - 1)}


def _rerank_rag_chunks(
    candidates: list[tuple[RagChunk, float]],
    question: str,
) -> list[RagChunk]:
    """Hybrid <10ms reranker combining BM25, bigram phrases, char 3-grams, heading boost & MMR."""
    if len(candidates) <= 1:
        return [c for c, _ in candidates]

    q_stems = _stemmed_tokens(question)
    q_stem_set = set(q_stems)
    q_bigrams = _query_bigrams(q_stems)
    q_trigrams = _char_trigrams(" ".join(_tokenize(question)))

    scores = [max(0.0, float(s)) for _, s in candidates]
    max_bm25 = max(scores) if scores else 1.0
    if max_bm25 <= 1e-9:
        max_bm25 = 1.0

    enriched: list[tuple[RagChunk, float, set[str]]] = []
    for (chunk, raw_bm25), norm_raw in zip(candidates, scores):
        bm25_norm = norm_raw / max_bm25

        c_stems = _stemmed_tokens(f"{chunk.heading} {chunk.content}")
        c_stem_set = set(c_stems)

        # Bigram phrase match bonus
        phrase_score = 0.0
        if q_bigrams and len(c_stems) >= 2:
            c_bigrams = _query_bigrams(c_stems)
            phrase_score = len(q_bigrams & c_bigrams) / len(q_bigrams)

        # Character 3-gram overlap (catches camelCase identifiers, hyphens, minor OCR typos)
        trigram_score = 0.0
        if q_trigrams:
            # Cap candidate trigram window so reranking stays strictly <10ms.
            c_trigrams = _char_trigrams(f"{chunk.heading} {chunk.content[:1500]}")
            if c_trigrams:
                trigram_score = len(q_trigrams & c_trigrams) / len(q_trigrams)

        # Heading coverage boost
        heading_score = 0.0
        if q_stem_set and chunk.heading:
            h_stems = set(_stemmed_tokens(chunk.heading))
            if h_stems:
                heading_score = len(q_stem_set & h_stems) / len(q_stem_set)

        combined = (
            0.50 * bm25_norm
            + 0.20 * phrase_score
            + 0.15 * trigram_score
            + 0.15 * heading_score
        )
        enriched.append((chunk, combined, c_stem_set))

    # Greedy MMR diversity selection so top hits cover distinct sections/pages.
    selected: list[tuple[RagChunk, set[str]]] = []
    remaining = list(enriched)
    while remaining:
        best_idx = 0
        best_mmr = -1e9
        for i, (chunk, rel, stem_set) in enumerate(remaining):
            max_sim = 0.0
            if selected and stem_set:
                for _, sel_stems in selected:
                    if not sel_stems:
                        continue
                    sim = len(stem_set & sel_stems) / max(1, len(stem_set | sel_stems))
                    if sim > max_sim:
                        max_sim = sim
            mmr = rel - 0.28 * max_sim
            if mmr > best_mmr:
                best_mmr = mmr
                best_idx = i
        chosen_chunk, _, chosen_stems = remaining.pop(best_idx)
        selected.append((chosen_chunk, chosen_stems))

    return [c for c, _ in selected]


def _build_fts_query(question: str) -> str:
    """Escape arbitrary punctuation/operators into a safe FTS5 ``OR`` query."""
    tokens = _tokenize(question)
    unique: list[str] = []
    seen: set[str] = set()
    for tok in tokens:
        if tok not in seen:
            seen.add(tok)
            unique.append(tok)
        if len(unique) >= 18:
            break
    if not unique:
        return ""
    return " OR ".join('"' + tok.replace('"', '""') + '"' for tok in unique)


def _split_long_paragraph(para: str, max_chars: int) -> list[str]:
    if len(para) <= max_chars:
        return [para]
    parts: list[str] = []
    start = 0
    n = len(para)
    while start < n:
        end = min(start + max_chars, n)
        if end < n:
            cut = para.rfind(" ", start + max_chars // 2, end)
            if cut > start:
                end = cut
        piece = para[start:end].strip()
        if piece:
            parts.append(piece)
        if end >= n:
            break
        start = max(end - min(_CHUNK_OVERLAP_CHARS, max_chars // 3), start + 1)
    return parts


def chunk_for_rag(
    text: str,
    *,
    target_chars: int = _CHUNK_TARGET_CHARS,
    overlap_chars: int = _CHUNK_OVERLAP_CHARS,
    page_count: int | None = None,
) -> list[RagChunk]:
    """Split document Markdown into overlapping paragraph-aligned chunks (LRU cached)."""
    if not text or not text.strip():
        return []

    cache_key = (
        len(text),
        zlib.adler32(text.encode("utf-8", errors="ignore")),
        page_count,
        int(target_chars),
        int(overlap_chars),
    )
    with _CACHE_LOCK:
        cached = _CHUNK_CACHE.get(cache_key)
        if cached is not None:
            _CHUNK_CACHE.move_to_end(cache_key)
            return list(cached)

    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    units: list[tuple[str, int | None, str]] = []
    current_heading = ""
    explicit_page: int | None = None

    for para in paragraphs:
        first_line = para.splitlines()[0].strip() if para else ""
        hm = _HEADING_LINE_RE.match(first_line)
        if hm:
            current_heading = hm.group(2).strip()[:160]
        pm = _PAGE_HINT_RE.search(first_line)
        if pm:
            try:
                explicit_page = max(1, int(pm.group(1)))
            except ValueError:
                pass
        for sub in _split_long_paragraph(para, target_chars):
            units.append((current_heading, explicit_page, sub))

    if not units:
        return []

    chunks: list[RagChunk] = []
    total_chars = max(1, sum(len(u[2]) for u in units))
    consumed_chars = 0
    i = 0
    chunk_idx = 0

    while i < len(units):
        buf: list[str] = []
        buf_len = 0
        chunk_heading = units[i][0]
        chunk_explicit_page = units[i][1]
        chunk_start_char = consumed_chars
        start_i = i

        while i < len(units):
            u_heading, u_page, u_text = units[i]
            add_len = len(u_text) + (2 if buf else 0)
            if buf and buf_len + add_len > target_chars:
                break
            if not chunk_heading and u_heading:
                chunk_heading = u_heading
            if chunk_explicit_page is None and u_page is not None:
                chunk_explicit_page = u_page
            buf.append(u_text)
            buf_len += add_len
            consumed_chars += len(u_text)
            i += 1

        content = "\n\n".join(buf).strip()
        if chunk_explicit_page is not None:
            page_hint = chunk_explicit_page
        elif page_count and page_count > 1:
            ratio = chunk_start_char / total_chars
            page_hint = min(page_count, max(1, int(ratio * page_count) + 1))
        else:
            page_hint = None

        chunks.append(
            RagChunk(
                chunk_index=chunk_idx,
                page_hint=page_hint,
                heading=chunk_heading,
                content=content,
            )
        )
        chunk_idx += 1

        if i >= len(units):
            break

        # Step back up to ~overlap_chars so adjacent chunks share boundary context.
        back = 0
        next_i = i
        while next_i - 1 > start_i and back + len(units[next_i - 1][2]) <= overlap_chars:
            next_i -= 1
            back += len(units[next_i][2])
        if next_i == i and i - start_i > 1:
            next_i = i - 1
            back = len(units[next_i][2])
        consumed_chars = max(0, consumed_chars - back)
        i = next_i

    with _CACHE_LOCK:
        _CHUNK_CACHE[cache_key] = tuple(chunks)
        _CHUNK_CACHE.move_to_end(cache_key)
        while len(_CHUNK_CACHE) > _MAX_CHUNK_CACHE:
            _CHUNK_CACHE.popitem(last=False)
    return chunks


def _is_sqlite(db: Session | None) -> bool:
    if db is None:
        return False
    try:
        return db.get_bind().dialect.name == "sqlite"
    except Exception:
        return False


def ensure_fts_table(db: Session | None) -> bool:
    """Create (or transparently upgrade to Porter stemming) ``document_chunks_fts`` on SQLite."""
    if not _is_sqlite(db):
        return False
    assert db is not None
    bind = db.get_bind()
    with _CACHE_LOCK:
        if bind in _FTS_INITIALIZED_BINDS:
            return True
    try:
        existing_sql = db.execute(
            sql_text(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'document_chunks_fts'"
            )
        ).scalar()
        if existing_sql and "porter" not in str(existing_sql).lower():
            # Seamless in-place upgrade for existing v3.17-v3.22 databases (re-indexed lazily).
            db.execute(sql_text("DROP TABLE IF EXISTS document_chunks_fts"))
        db.execute(
            sql_text(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks_fts USING fts5(
                    file_id UNINDEXED,
                    user_id UNINDEXED,
                    chunk_index UNINDEXED,
                    page_hint UNINDEXED,
                    heading,
                    content,
                    tokenize = 'porter unicode61 remove_diacritics 2'
                )
                """
            )
        )
        with _CACHE_LOCK:
            _FTS_INITIALIZED_BINDS.add(bind)
        return True
    except Exception as exc:  # pragma: no cover - e.g. FTS5 disabled build
        logger.warning("SQLite FTS5 unavailable, using Python BM25 fallback: %s", exc)
        return False


def index_document(
    db: Session | None,
    *,
    file_id: int,
    user_id: int,
    text: str | None,
    page_count: int | None = None,
    commit: bool = False,
) -> int:
    """Replace indexed FTS5 chunks for ``file_id``."""
    if not ensure_fts_table(db):
        return 0
    assert db is not None
    db.execute(
        sql_text("DELETE FROM document_chunks_fts WHERE file_id = :fid"),
        {"fid": int(file_id)},
    )
    try:
        from app.services import embeddings

        embeddings.clear_document_vectors(db, int(file_id))
    except Exception:
        pass
    chunks = chunk_for_rag(text or "", page_count=page_count)
    if chunks:
        db.execute(
            sql_text(
                """
                INSERT INTO document_chunks_fts
                    (file_id, user_id, chunk_index, page_hint, heading, content)
                VALUES
                    (:file_id, :user_id, :chunk_index, :page_hint, :heading, :content)
                """
            ),
            [
                {
                    "file_id": int(file_id),
                    "user_id": int(user_id),
                    "chunk_index": c.chunk_index,
                    "page_hint": c.page_hint,
                    "heading": c.heading,
                    "content": c.content,
                }
                for c in chunks
            ],
        )
    if commit:
        db.commit()
    return len(chunks)


def delete_document_index(
    db: Session | None, file_id: int, *, commit: bool = False
) -> None:
    """Delete indexed FTS5 chunks belonging to ``file_id``."""
    if not ensure_fts_table(db):
        return
    assert db is not None
    db.execute(
        sql_text("DELETE FROM document_chunks_fts WHERE file_id = :fid"),
        {"fid": int(file_id)},
    )
    try:
        from app.services import embeddings

        embeddings.clear_document_vectors(db, int(file_id))
    except Exception:
        pass
    if commit:
        db.commit()


def _python_bm25_rank(
    chunks: list[RagChunk], question: str, *, limit: int = 30
) -> list[tuple[RagChunk, float]]:
    """Lightweight stemmed BM25 scorer with 3x heading boost for non-SQLite/test callers."""
    q_tokens = _stemmed_tokens(question)
    if not chunks or not q_tokens:
        return []

    doc_tokens = [
        _stemmed_tokens(c.heading) * 3 + _stemmed_tokens(c.content)
        for c in chunks
    ]
    avg_dl = max(1.0, sum(len(d) for d in doc_tokens) / len(doc_tokens))
    df: Counter[str] = Counter()
    for toks in doc_tokens:
        for t in set(toks):
            df[t] += 1

    n_docs = len(chunks)
    k1 = 1.5
    b = 0.75
    scored: list[tuple[RagChunk, float]] = []

    for chunk, toks in zip(chunks, doc_tokens):
        if not toks:
            continue
        tf = Counter(toks)
        dl = len(toks)
        score = 0.0
        for qt in q_tokens:
            f = tf.get(qt, 0)
            if not f:
                continue
            idf = math.log(1.0 + (n_docs - df[qt] + 0.5) / (df[qt] + 0.5))
            denom = f + k1 * (1.0 - b + b * (dl / avg_dl))
            score += idf * ((f * (k1 + 1.0)) / denom)
        if score > 0:
            scored.append((chunk, score))

    scored.sort(key=lambda item: (-item[1], item[0].chunk_index))
    return scored[:limit]


def _evenly_spaced_indices(total: int, count: int) -> list[int]:
    if total <= 0 or count <= 0:
        return []
    if count >= total:
        return list(range(total))
    if count == 1:
        return [0]
    step = (total - 1) / (count - 1)
    seen: set[int] = set()
    out: list[int] = []
    for k in range(count):
        idx = min(total - 1, round(k * step))
        if idx not in seen:
            seen.add(idx)
            out.append(idx)
    return out


def _format_chunk(chunk: RagChunk) -> str:
    tags: list[str] = []
    if chunk.heading:
        tags.append(f"Section: {chunk.heading}")
    if chunk.page_hint is not None:
        tags.append(f"~Page {chunk.page_hint}")
    header = f"[{' | '.join(tags)}]\n" if tags else ""
    return f"{header}{chunk.content}"


def retrieve_chunks_for_document(
    db: Session | None,
    *,
    file_id: int | None,
    user_id: int | None,
    doc_text: str,
    question: str,
    max_chars: int,
    page_count: int | None = None,
) -> tuple[str, bool, int]:
    """Retrieve top BM25 chunks within ``max_chars``, or return full text if small.

    Returns ``(context_text, rag_used, chunks_selected)``.
    """
    if len(doc_text) <= max_chars:
        return doc_text, False, 1

    fts_query = _build_fts_query(question)
    scored_candidates: list[tuple[RagChunk, float]] = []

    if (
        db is not None
        and file_id is not None
        and user_id is not None
        and fts_query
        and ensure_fts_table(db)
    ):
        try:
            cnt = db.execute(
                sql_text("SELECT COUNT(*) FROM document_chunks_fts WHERE file_id = :fid"),
                {"fid": int(file_id)},
            ).scalar()
            if not cnt:
                index_document(
                    db,
                    file_id=int(file_id),
                    user_id=int(user_id),
                    text=doc_text,
                    page_count=page_count,
                    commit=True,
                )
            rows = db.execute(
                sql_text(
                    """
                    SELECT chunk_index, page_hint, heading, content,
                           bm25(document_chunks_fts, 0.0, 0.0, 0.0, 0.0, 3.0, 1.0) AS score
                    FROM document_chunks_fts
                    WHERE document_chunks_fts MATCH :q
                      AND file_id = :fid
                      AND user_id = :uid
                    ORDER BY score ASC, chunk_index ASC
                    LIMIT 30
                    """
                ),
                {"q": fts_query, "fid": int(file_id), "uid": int(user_id)},
            ).all()
            scored_candidates = [
                (
                    RagChunk(
                        chunk_index=int(r[0]),
                        page_hint=int(r[1]) if r[1] is not None else None,
                        heading=str(r[2] or ""),
                        content=str(r[3] or ""),
                    ),
                    abs(float(r[4])) if r[4] is not None else 1.0,
                )
                for r in rows
            ]
        except Exception as exc:
            logger.debug("FTS5 lookup failed, falling back to Python BM25: %s", exc)
            scored_candidates = []

    all_chunks = chunk_for_rag(doc_text, page_count=page_count)
    if not all_chunks:
        return doc_text[:max_chars], False, 1

    if not scored_candidates and fts_query:
        scored_candidates = _python_bm25_rank(all_chunks, question, limit=30)

    # Hybrid Dense + Porter-BM25 Reciprocal Rank Fusion (RRF) when MiniLM ONNX is installed (A8).
    try:
        from app.services import embeddings

        if embeddings.is_installed():
            dense_hits = embeddings.dense_search_document(
                db,
                file_id=file_id,
                chunks=all_chunks,
                question=question,
                top_k=25,
            )
            if dense_hits:
                chunk_by_idx_rrf = {c.chunk_index: c for c in all_chunks}
                bm25_order = [c.chunk_index for c, _ in scored_candidates]
                dense_order = [idx for idx, _ in dense_hits]
                fused_scores = embeddings.reciprocal_rank_fusion(
                    [bm25_order, dense_order], k=60
                )
                scored_candidates = [
                    (chunk_by_idx_rrf[idx], score)
                    for idx, score in sorted(
                        fused_scores.items(), key=lambda kv: (-kv[1], kv[0])
                    )
                    if idx in chunk_by_idx_rrf
                ][:30]
    except Exception as exc:
        logger.debug("Hybrid RRF fusion skipped: %s", exc)

    ranked_rows: list[RagChunk] = (
        _rerank_rag_chunks(scored_candidates, question) if scored_candidates else []
    )

    # Broad thematic questions ("what happens overall?") may match zero non-stop terms;
    # sample evenly across start, middle, and end so the whole book is represented.
    if not ranked_rows:
        sample_budget_count = max(3, max_chars // _CHUNK_TARGET_CHARS)
        ranked_rows = [
            all_chunks[idx] for idx in _evenly_spaced_indices(len(all_chunks), sample_budget_count)
        ]

    chunk_by_idx = {c.chunk_index: c for c in all_chunks}
    selected_map: dict[int, RagChunk] = {}
    used_chars = 0

    def _try_add(chunk: RagChunk) -> bool:
        nonlocal used_chars
        if chunk.chunk_index in selected_map:
            return True
        formatted_len = len(_format_chunk(chunk)) + (2 if selected_map else 0)
        if selected_map and used_chars + formatted_len > max_chars:
            return False
        selected_map[chunk.chunk_index] = chunk
        used_chars += formatted_len
        return True

    # Anchor with top reranked hits first; stitch immediate neighbor of top hit when
    # a sentence or same-section explanation crosses a chunk boundary.
    q_stem_set = set(_stemmed_tokens(question))
    for rank_pos, chunk in enumerate(ranked_rows):
        added = _try_add(chunk)
        if added and rank_pos == 0:
            nxt = chunk_by_idx.get(chunk.chunk_index + 1)
            if nxt is not None:
                ends_mid = not chunk.content.rstrip().endswith((".", "!", "?", '"', "'", ")"))
                same_sec = bool(chunk.heading and nxt.heading == chunk.heading)
                nxt_hits = bool(q_stem_set & set(_stemmed_tokens(nxt.content)))
                if ends_mid or (same_sec and nxt_hits):
                    _try_add(nxt)
    if all_chunks[0].chunk_index not in selected_map and used_chars + len(_format_chunk(all_chunks[0])) <= max_chars:
        _try_add(all_chunks[0])

    ordered = [selected_map[idx] for idx in sorted(selected_map)]
    combined = "\n\n".join(_format_chunk(c) for c in ordered)
    if len(combined) > max_chars:
        combined = combined[:max_chars]
    return combined, True, len(ordered)


def extractive_answer_for_document(
    db: Session | None,
    *,
    file_id: int | None,
    user_id: int | None,
    doc_text: str,
    question: str,
    page_count: int | None = None,
    max_passages: int = 3,
) -> dict[str, Any]:
    """Instant (<20ms) LLM-free Extractive Passage Q&A for Tier D & low-RAM devices (A8).

    Ranks passages via Porter-BM25 + optional MiniLM RRF + sentence-level term
    coverage and returns cited verbatim excerpts without touching Ollama.
    """
    clean_text = (doc_text or "").strip()
    clean_q = (question or "").strip()
    if not clean_text or not clean_q:
        return {
            "answer": "Please ask a question about a document that has extracted text.",
            "citations": [],
        }

    chunks = chunk_for_rag(clean_text, page_count=page_count)
    if not chunks:
        return {
            "answer": "No searchable passages were found in this document.",
            "citations": [],
        }

    bm25_hits = _python_bm25_rank(chunks, clean_q, limit=16)
    candidates = list(bm25_hits)
    try:
        from app.services import embeddings

        if embeddings.is_installed():
            dense_hits = embeddings.dense_search_document(
                db, file_id=file_id, chunks=chunks, question=clean_q, top_k=16
            )
            if dense_hits:
                by_idx = {c.chunk_index: c for c in chunks}
                fused = embeddings.reciprocal_rank_fusion(
                    [[c.chunk_index for c, _ in bm25_hits], [i for i, _ in dense_hits]],
                    k=60,
                )
                candidates = [
                    (by_idx[idx], sc)
                    for idx, sc in sorted(fused.items(), key=lambda kv: (-kv[1], kv[0]))
                    if idx in by_idx
                ][:16]
    except Exception:
        pass

    if not candidates:
        return {
            "answer": (
                "No direct passages matching those terms were found in this document. "
                "Try using key words or phrases that appear in the text."
            ),
            "citations": [],
        }

    ranked = _rerank_rag_chunks(candidates, clean_q)[:max_passages]
    q_stems = set(_stemmed_tokens(clean_q))
    bullets: list[str] = []
    citations: list[str] = []
    for ch in ranked:
        sents = [
            s.strip()
            for s in re.split(r"(?<=[.!?])\s+|\n+", ch.content)
            if len(s.strip()) >= 20
        ]
        if sents:
            scored_sents = sorted(
                sents,
                key=lambda s: (
                    len(q_stems & set(_stemmed_tokens(s))),
                    min(len(s), 260),
                ),
                reverse=True,
            )
            excerpt = " ".join(scored_sents[:2]).strip()
        else:
            excerpt = ch.content[:320].strip()
        if len(excerpt) > 420:
            excerpt = excerpt[:417].rstrip() + "..."

        cite_parts: list[str] = []
        if ch.heading:
            cite_parts.append(f"Section: {ch.heading}")
        if ch.page_hint is not None:
            cite_parts.append(f"~Page {ch.page_hint}")
        cite_str = " | ".join(cite_parts) if cite_parts else f"Passage {ch.chunk_index + 1}"
        if cite_str not in citations:
            citations.append(cite_str)
        bullets.append(f"- {excerpt} **[{cite_str}]**")

    answer = (
        "**Closest matching passages (Instant Extractive Search):**\n\n"
        + "\n\n".join(bullets)
    )
    return {"answer": answer, "citations": citations}


def retrieve_chunks_for_collection(
    db: Session | None,
    *,
    user_id: int | None,
    documents: list[dict[str, Any]],
    question: str,
    max_total_chars: int,
) -> tuple[list[dict[str, Any]], bool, int]:
    """Retrieve relevant chunks across ALL documents in a folder within ``max_total_chars``.

    Returns ``(contexts, rag_used, total_chunks)`` where each context dict has:
    ``file_id``, ``filename``, ``block``, ``snippet``, ``page_number``.
    """
    non_empty = [d for d in documents if str(d.get("text") or "").strip()]
    if not non_empty:
        return [], False, 0

    total_raw = sum(len(str(d.get("text") or "")) for d in non_empty)
    if total_raw <= max_total_chars and len(non_empty) <= 8:
        contexts = []
        for d in non_empty:
            fname = str(d.get("filename") or f"doc-{d['file_id']}")
            txt = str(d.get("text") or "")
            contexts.append(
                {
                    "file_id": int(d["file_id"]),
                    "filename": fname,
                    "block": f"=== DOCUMENT [file_id={d['file_id']}]: {fname} ===\n{txt}",
                    "snippet": txt[:140].strip(),
                    "page_number": None,
                }
            )
        return contexts, False, len(contexts)

    fts_query = _build_fts_query(question)
    doc_by_id: dict[int, dict[str, Any]] = {int(d["file_id"]): d for d in non_empty}
    # Lower score = better rank when coming from SQLite BM25 (negative magnitude).
    scored_hits: list[tuple[float, int, RagChunk]] = []

    use_fts = bool(db is not None and user_id is not None and fts_query and ensure_fts_table(db))
    if use_fts and db is not None:
        try:
            doc_ids = list(doc_by_id.keys())
            placeholders = ", ".join(f":id_{k}" for k in range(len(doc_ids)))
            id_params = {f"id_{k}": fid for k, fid in enumerate(doc_ids)}
            indexed_rows = db.execute(
                sql_text(
                    f"SELECT DISTINCT file_id FROM document_chunks_fts WHERE file_id IN ({placeholders})"
                ),
                id_params,
            ).all()
            indexed_ids = {int(r[0]) for r in indexed_rows}
            did_index = False
            for fid, d in doc_by_id.items():
                if fid not in indexed_ids:
                    index_document(
                        db,
                        file_id=fid,
                        user_id=int(user_id),  # type: ignore[arg-type]
                        text=str(d.get("text") or ""),
                        page_count=d.get("page_count"),
                        commit=False,
                    )
                    did_index = True
            if did_index:
                db.commit()

            rows = db.execute(
                sql_text(
                    f"""
                    SELECT file_id, chunk_index, page_hint, heading, content,
                           bm25(document_chunks_fts, 0.0, 0.0, 0.0, 0.0, 3.0, 1.0) AS score
                    FROM document_chunks_fts
                    WHERE document_chunks_fts MATCH :q
                      AND user_id = :uid
                      AND file_id IN ({placeholders})
                    ORDER BY score ASC, chunk_index ASC
                    LIMIT 45
                    """
                ),
                {"q": fts_query, "uid": int(user_id), **id_params},  # type: ignore[arg-type]
            ).all()
            for r in rows:
                scored_hits.append(
                    (
                        float(r[5]),
                        int(r[0]),
                        RagChunk(
                            chunk_index=int(r[1]),
                            page_hint=int(r[2]) if r[2] is not None else None,
                            heading=str(r[3] or ""),
                            content=str(r[4] or ""),
                        ),
                    )
                )
        except Exception as exc:
            logger.debug("Collection FTS5 lookup failed, falling back to Python BM25: %s", exc)
            scored_hits = []

    if not scored_hits and fts_query:
        for fid, d in doc_by_id.items():
            chunks = chunk_for_rag(str(d.get("text") or ""), page_count=d.get("page_count"))
            for ch, score in _python_bm25_rank(chunks, question, limit=6):
                scored_hits.append((-score, fid, ch))
        scored_hits.sort(key=lambda item: (item[0], item[2].chunk_index))

    if not scored_hits:
        # Fallback evenly across documents up to budget.
        per_doc = max(1200, max_total_chars // max(1, len(non_empty)))
        contexts = []
        used = 0
        for d in non_empty:
            fname = str(d.get("filename") or f"doc-{d['file_id']}")
            chunks = chunk_for_rag(str(d.get("text") or ""), page_count=d.get("page_count"))
            ch = chunks[0] if chunks else RagChunk(0, None, "", str(d.get("text") or "")[:per_doc])
            text_part = _format_chunk(ch)[:per_doc]
            block = f"=== DOCUMENT [file_id={d['file_id']}]: {fname} ===\n{text_part}"
            if used + len(block) > max_total_chars and contexts:
                break
            contexts.append(
                {
                    "file_id": int(d["file_id"]),
                    "filename": fname,
                    "block": block,
                    "snippet": ch.content[:140].strip(),
                    "page_number": ch.page_hint,
                }
            )
            used += len(block)
        return contexts, True, len(contexts)

    # Diversity pass: 1 best chunk per matched file first, then fill by global relevance.
    chosen_by_file: dict[int, list[RagChunk]] = {}
    chosen_keys: set[tuple[int, int]] = set()
    used_chars = 0

    def _try_pick(fid: int, ch: RagChunk) -> bool:
        nonlocal used_chars
        key = (fid, ch.chunk_index)
        if key in chosen_keys:
            return True
        fname = str(doc_by_id[fid].get("filename") or f"doc-{fid}")
        overhead = 0 if fid in chosen_by_file else len(f"=== DOCUMENT [file_id={fid}]: {fname} ===\n") + 2
        piece_len = overhead + len(_format_chunk(ch)) + 2
        if chosen_keys and used_chars + piece_len > max_total_chars:
            return False
        chosen_by_file.setdefault(fid, []).append(ch)
        chosen_keys.add(key)
        used_chars += piece_len
        return True

    seen_files: set[int] = set()
    for _, fid, ch in scored_hits:
        if fid not in seen_files:
            seen_files.add(fid)
            _try_pick(fid, ch)
    for _, fid, ch in scored_hits:
        _try_pick(fid, ch)

    contexts = []
    total_chunks = 0
    for fid, file_chunks in chosen_by_file.items():
        fname = str(doc_by_id[fid].get("filename") or f"doc-{fid}")
        ordered = sorted(file_chunks, key=lambda c: c.chunk_index)
        body = "\n\n".join(_format_chunk(c) for c in ordered)
        top = file_chunks[0]
        contexts.append(
            {
                "file_id": fid,
                "filename": fname,
                "block": f"=== DOCUMENT [file_id={fid}]: {fname} ===\n{body}",
                "snippet": top.content[:140].strip(),
                "page_number": top.page_hint,
            }
        )
        total_chunks += len(ordered)

    return contexts, True, total_chunks
