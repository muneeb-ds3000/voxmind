"""Comprehensive tests for VoxMind v3.24 architectural & performance upgrades (A1-A6, A8, B1-B5)."""

from __future__ import annotations

import hashlib
import json
import struct
import wave
from pathlib import Path

import pytest
from PIL import Image
from sqlalchemy import create_engine, text as sql_text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.tiers import Tier
from app.db.base import Base
from app.models.enums import OutputMode
from app.services import checkpoints, embeddings, event_bus, rag, speech_to_text
from app.services.audio import audio_file, live_stream, segment_cache
from app.services.audio.tts.base import AudioData, ChunkTiming
from app.services.extraction import artifact_cache
from app.services.extraction.extractors import ExtractionResult
from app.services.image_understanding import description as img_desc
from app.services.models import llama_server_client, ollama_client, registry


# --------------------------------------------------------------------------- #
# A6: SHA-256 Extraction Artifact Cache
# --------------------------------------------------------------------------- #
def test_extraction_artifact_cache_roundtrip(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path))
    emb_src = tmp_path / "src_emb"
    emb_src.mkdir()
    (emb_src / "img_1.png").write_bytes(b"fake-png-bytes")

    sha = hashlib.sha256(b"identical-document-payload").hexdigest()
    orig = ExtractionResult(
        text="# Chapter 1\n\n" + ("Gregor Samsa awoke one morning. " * 20),
        page_count=12,
        embedded_image_count=1,
    )
    artifact_cache.save_cached_extraction(sha, "PDF", orig, emb_src)

    emb_dst = tmp_path / "dst_emb"
    restored = artifact_cache.load_cached_extraction(sha, "PDF", emb_dst)
    assert restored is not None
    assert restored.text == orig.text
    assert restored.page_count == 12
    assert restored.embedded_image_count == 1
    assert (emb_dst / "img_1.png").read_bytes() == b"fake-png-bytes"


# --------------------------------------------------------------------------- #
# A3: SQLite Checkpointed Resumable Jobs + Multiplexed SSE Event Bus
# --------------------------------------------------------------------------- #
def test_checkpoints_save_load_and_clear(tmp_path):
    from app.models.enums import FileCategory, FileType, ProcessingStatus
    from app.models.processed_content import ProcessedContent
    from app.models.uploaded_file import UploadedFile
    from app.models.user import User

    db_file = tmp_path / "cp.db"
    eng = create_engine(f"sqlite:///{db_file}")
    Base.metadata.create_all(eng)
    with Session(eng) as db:
        u = User(name="Tester", email="cp@example.com", hashed_password="x", is_verified=True)
        db.add(u)
        db.flush()
        uf = UploadedFile(
            user_id=u.id,
            original_filename="book.pdf",
            stored_path="book.pdf",
            file_type=FileType.PDF,
            category=FileCategory.DOCUMENT,
            mime_type="application/pdf",
            size_bytes=1234,
        )
        db.add(uf)
        db.flush()
        pc = ProcessedContent(uploaded_file_id=uf.id, status=ProcessingStatus.EXTRACTED)
        db.add(pc)
        db.commit()
        pc_id = pc.id

    tok = checkpoints.set_checkpoint_engine(eng)
    try:
        phash = checkpoints.compute_params_hash("summarize", "qwen3.5:4b", "balanced")
        checkpoints.save_checkpoint(pc_id, "summarize", phash, 1, "Partial chunk one.")
        checkpoints.save_checkpoint(pc_id, "summarize", phash, 2, "Partial chunk two.")
        loaded = checkpoints.load_checkpoints(pc_id, "summarize", phash)
        assert loaded == {1: "Partial chunk one.", 2: "Partial chunk two."}

        # Upsert existing chunk index cleanly
        checkpoints.save_checkpoint(pc_id, "summarize", phash, 2, "Partial chunk two updated.")
        assert checkpoints.load_checkpoints(pc_id, "summarize", phash)[2] == "Partial chunk two updated."

        checkpoints.clear_checkpoints(pc_id, "summarize")
        assert checkpoints.load_checkpoints(pc_id, "summarize", phash) == {}
    finally:
        checkpoints.reset_checkpoint_engine(tok)
        eng.dispose()


def test_event_bus_publish_and_sse_framing():
    q = event_bus.subscribe(user_id=77)
    try:
        event_bus.publish("job_progress", {"processed_content_id": 9, "current": 2, "total": 5}, user_id=77)
        item = q.get_nowait()
        assert item["event"] == "job_progress"
        assert item["data"]["current"] == 2
    finally:
        event_bus.unsubscribe(q, user_id=77)

    gen = event_bus.iter_sse_events(user_id=88, heartbeat_seconds=0.05, max_events=1)
    first_frame = next(gen)
    assert first_frame.startswith("event: connected")
    event_bus.publish("audio_live_done", {"processed_content_id": 5, "mode": "full_text"}, user_id=88)
    second_frame = next(gen)
    assert "event: audio_live_done" in second_frame
    assert '"processed_content_id": 5' in second_frame


# --------------------------------------------------------------------------- #
# A5: Perceptual dHash Deduplication + B3 CPU Vision Selection
# --------------------------------------------------------------------------- #
def test_perceptual_dhash_catches_reencoded_near_duplicates(tmp_path):
    img1 = Image.new("RGB", (128, 128), (240, 240, 240))
    for x in range(16, 112):
        for y in range(20, 60):
            img1.putpixel((x, y), (30, 80, 180))
    p1 = tmp_path / "img_1.png"
    p2 = tmp_path / "img_2.jpg"
    img1.save(p1, format="PNG")
    # Save same visual content as JPEG (different SHA-256 bytes, nearly identical perceptual gradient!)
    img1.save(p2, format="JPEG", quality=82)

    assert p1.read_bytes() != p2.read_bytes()
    h1 = img_desc.compute_dhash(p1)
    h2 = img_desc.compute_dhash(p2)
    assert h1 is not None and h2 is not None
    assert img_desc.hamming_distance(h1, h2) <= 3

    items = img_desc.inspect_embedded_images(tmp_path)
    assert len(items) == 2
    assert items[0]["is_duplicate"] is False
    assert items[1]["is_duplicate"] is True
    assert "duplicate" in (items[1]["filter_reason"] or "").lower()


def test_b3_cpu_vision_model_selected_on_cpu_only_tier_b(monkeypatch):
    from types import SimpleNamespace

    fake_decision = SimpleNamespace(tier=Tier.B, gpu_usable=False)
    monkeypatch.setattr("app.core.tiers.get_active_tier", lambda: fake_decision)
    monkeypatch.setattr(ollama_client, "list_models", lambda *a, **k: ["qwen3.5:4b-q4_K_M", "moondream:latest"])
    spec = registry.resolve(Tier.B, registry.Task.IMAGE_DESCRIPTION)
    assert spec.model == "moondream:latest"

    # When moondream is NOT installed, falls back transparently to Tier B default
    monkeypatch.setattr(ollama_client, "list_models", lambda *a, **k: ["qwen3.5:4b-q4_K_M"])
    spec_fallback = registry.resolve(Tier.B, registry.Task.IMAGE_DESCRIPTION)
    assert spec_fallback.model == settings.OLLAMA_MODEL_TIER_B


# --------------------------------------------------------------------------- #
# A2: Per-Segment TTS Cache + Seek-First Priority Queue + OGG/Opus Compression
# --------------------------------------------------------------------------- #
class _CacheableFakeTTS:
    name = "kokoro-onnx-cpu"
    sample_rate = 24000
    enable_segment_cache = True

    def __init__(self) -> None:
        self._voice = "af_heart"
        self._lang_code = "a"
        self.calls: list[str] = []

    def parallel_workers(self) -> int:
        return 1

    def synthesize(self, text: str) -> AudioData:
        self.calls.append(text)
        # 0.25s silence PCM16 @ 24kHz
        n_samples = 6000
        pcm = struct.pack("<" + "h" * n_samples, *([120] * n_samples))
        return AudioData(
            pcm=pcm,
            sample_rate=24000,
            timings=(ChunkTiming(text=text, start_time=0.0, end_time=0.25),),
        )


def test_tts_segment_cache_and_seek_first_zero_duplicate_work(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path))
    monkeypatch.setattr(settings, "TTS_MAX_CHARS_PER_SEGMENT", 30)

    eng = _CacheableFakeTTS()
    text = "First sentence here. Second sentence here. Third sentence here. Fourth sentence here."

    # Priority queue asks for segment index 3 right away
    priority_requests = [3]
    priority_seen: list[int] = []
    out1 = tmp_path / "run1.wav"
    _, dur1, _ = audio_file.render_with_timings(
        eng,
        text,
        out1,
        pop_priority_index=lambda: priority_requests.pop(0) if priority_requests else None,
        on_priority_segment=lambda idx, _blk: priority_seen.append(idx),
    )
    assert dur1 > 0.5
    assert priority_seen == [3]
    # Every segment synthesized EXACTLY ONCE despite segment 3 being prioritized out-of-order!
    assert len(eng.calls) == 4

    # Second run on identical text hits segment cache 100% -> ZERO engine calls!
    eng2 = _CacheableFakeTTS()
    out2 = tmp_path / "run2.wav"
    audio_file.render_with_timings(eng2, text, out2)
    assert eng2.calls == []

    # OGG/Opus compression via soundfile produces valid smaller audio with matching duration
    ogg_out = tmp_path / "run1.ogg"
    res_ogg = audio_file.compress_wav_to_opus(out1, ogg_out)
    assert res_ogg is not None and ogg_out.is_file()
    assert ogg_out.stat().st_size < out1.stat().st_size
    assert abs(audio_file.wav_duration_seconds(ogg_out) - dur1) < 0.08


# --------------------------------------------------------------------------- #
# A8: WordPiece, RRF & Tier D Instant Extractive Passage Q&A
# --------------------------------------------------------------------------- #
def test_embeddings_wordpiece_rrf_and_tier_d_extractive_qa(tmp_path):
    vocab_file = tmp_path / "vocab.txt"
    vocab_file.write_text("[PAD]\n[UNK]\n[CLS]\n[SEP]\nkafka\nmeta\n##morph\n##osis\n", encoding="utf-8")
    tok = embeddings.WordPieceTokenizer(vocab_file)
    ids, mask = tok.encode_batch(["Kafka metamorphosis"])
    assert ids[0][0] == tok.cls_id
    assert ids[0][-1] == tok.sep_id
    assert sum(mask[0]) == len(ids[0])

    fused = embeddings.reciprocal_rank_fusion([[2, 0, 1], [1, 2, 3]], k=60)
    assert fused[2] > fused[0]
    assert fused[1] > fused[3]

    doc = (
        "# Chapter 1\n\n"
        "One morning, when Gregor Samsa woke from troubled dreams, he found himself "
        "transformed in his bed into a horrible vermin. His room was quiet and small.\n\n"
        "# Chapter 2\n\n"
        "His sister Grete brought him milk and fresh vegetables on a newspaper tray each morning."
    )
    ans = rag.extractive_answer_for_document(
        None,
        file_id=None,
        user_id=None,
        doc_text=doc,
        question="What did Grete bring Gregor?",
        page_count=4,
    )
    assert "Grete" in ans["answer"]
    assert len(ans["citations"]) >= 1


# --------------------------------------------------------------------------- #
# B2: VAD Silence Trimmer & Moonshine Token Decoder
# --------------------------------------------------------------------------- #
def test_stt_vad_trimmer_and_moonshine_decoder():
    import numpy as np

    silence = np.zeros(16000, dtype=np.float32)  # 1s silence
    speech = (np.sin(np.linspace(0, 400, 8000)) * 0.25).astype(np.float32)  # 0.5s tone
    clip = np.concatenate([silence, speech, silence])
    trimmed = speech_to_text._trim_silence_vad(clip)
    assert trimmed.size < clip.size * 0.65
    assert trimmed.size >= 8000

    tok_json = {
        "model": {
            "vocab": {
                "<pad>": 0,
                "<s>": 1,
                "</s>": 2,
                "\u2581hello": 3,
                "\u2581world": 4,
            }
        }
    }
    assert speech_to_text._decode_moonshine_tokens([3, 4], tok_json) == "hello world"


# --------------------------------------------------------------------------- #
# B1 & B5: Direct llama-server Manifest Resolver + Compact Quant Profile
# --------------------------------------------------------------------------- #
def test_llama_server_manifest_resolver_and_compact_quant(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "MODELS_DIR", str(tmp_path / "models"))

    # Build a fake Ollama models store with manifest + GGUF blob
    om_root = tmp_path / "ollama-models"
    manifest_dir = om_root / "manifests" / "registry.ollama.ai" / "library" / "qwen3.5"
    blobs_dir = om_root / "blobs"
    manifest_dir.mkdir(parents=True)
    blobs_dir.mkdir(parents=True)

    digest = "sha256:abcdef1234567890"
    blob_path = blobs_dir / digest.replace(":", "-")
    blob_path.write_bytes(b"GGUF-mock-weights")
    (manifest_dir / "4b-q4_K_M").write_text(
        json.dumps(
            {
                "layers": [
                    {
                        "mediaType": "application/vnd.ollama.image.model",
                        "digest": digest,
                    }
                ]
            }
        ),
        encoding="utf-8",
    )

    resolved = llama_server_client.resolve_ollama_gguf_blob(
        "qwen3.5:4b-q4_K_M", ollama_models_dir=om_root
    )
    assert resolved == blob_path

    # B5 compact quant profile selects IQ4_XS when installed, else falls back cleanly
    llama_server_client.write_engine_config(quant_profile="compact")
    assert (
        ollama_client.resolve_quant_model(
            "qwen3.5:4b-q4_K_M",
            installed=["qwen3.5:4b-q4_K_M", "qwen3.5:4b-iq4_xs"],
        )
        == "qwen3.5:4b-iq4_xs"
    )
    assert (
        ollama_client.resolve_quant_model(
            "qwen3.5:4b-q4_K_M",
            installed=["qwen3.5:4b-q4_K_M"],
        )
        == "qwen3.5:4b-q4_K_M"
    )
    llama_server_client.write_engine_config(engine="ollama", quant_profile="standard")
