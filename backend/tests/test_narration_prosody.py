"""Regression tests for v3.35 expressive Story & Play TTS prosody engine."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.services.audio import audio_file, narration_prosody, segment_cache
from app.services.audio.tts.base import AudioData, ChunkTiming


def test_detect_narration_mode_play_story_and_standard():
    play_md = (
        "## Act II, Scene 2\n\n"
        "[Enter Juliet above at a window.]\n\n"
        "ROMEO: But soft, what light through yonder window breaks?\n"
        "JULIET: O Romeo, Romeo, wherefore art thou Romeo?\n"
        "ROMEO: Shall I hear more, or shall I speak at this?\n"
        "JULIET: Tis but thy name that is my enemy.\n"
    )
    assert narration_prosody.detect_narration_mode(play_md, play_md) == "play"

    story_md = (
        "# The Metamorphosis\n\n"
        "## Chapter I\n\n"
        "One morning, when Gregor Samsa woke from troubled dreams, he found himself "
        "transformed in his bed into a horrible vermin. He lay on his armour-like back "
        "and wondered quietly what had happened to him.\n\n"
        '"Gregor!" cried his mother from behind the locked wooden door. "It is quarter to seven!"\n\n'
        '"Yes, yes, thank you Mother, I am getting up right now," replied Gregor softly, '
        'though his voice sounded strange and trembling.\n\n'
        '"Did you hear that?" whispered his sister anxiously.\n'
    )
    assert narration_prosody.detect_narration_mode(story_md, story_md) == "story"

    study_md = (
        "# Chapter 17 – Software Testing Strategies\n\n"
        "## 1. Strategic Approach\n\n"
        "- Technical reviews before testing\n"
        "- Testing starts small and grows larger\n"
        "- Different tests at different stages\n\n"
        "```python\n"
        "assert add(2, 2) == 4\n"
        "```\n"
    )
    assert narration_prosody.detect_narration_mode(study_md, study_md) == "standard"


def test_play_prosody_assigns_distinct_voices_and_narrates_stage_directions():
    play_text = (
        "Act I.\n\n"
        "[Enter Romeo slowly.]\n\n"
        "ROMEO: But soft, what light breaks?\n"
        "JULIET: O Romeo, wherefore art thou Romeo?\n"
        "ROMEO: I take thee at thy word!\n"
        "JULIET: Art thou not Romeo?\n"
    )
    mode, segments = narration_prosody.build_prosody_segments(
        play_text,
        raw_markdown="## Act I\n\n" + play_text,
        style="auto",
        base_voice="af_heart",
    )
    assert mode == "play"
    units = [u for seg in segments for u in seg.units]

    heading_u = next(u for u in units if u.kind == "heading")
    assert heading_u.speed < 0.92
    assert heading_u.pause_after_ms >= 900

    stage_u = next(u for u in units if u.kind == "stage_direction")
    assert stage_u.voice_override is None
    assert "Enter Romeo slowly" in stage_u.text

    romeo_lines = [u for u in units if "what light" in u.text or "take thee" in u.text]
    juliet_lines = [u for u in units if "wherefore" in u.text or "Art thou" in u.text]
    assert len(romeo_lines) == 2 and len(juliet_lines) == 2
    assert romeo_lines[0].voice_override == romeo_lines[1].voice_override
    assert juliet_lines[0].voice_override == juliet_lines[1].voice_override
    assert romeo_lines[0].voice_override != juliet_lines[0].voice_override
    # Speaker prefix stripped so the actor voice delivers the line directly
    assert not romeo_lines[0].text.startswith("ROMEO:")
    assert not juliet_lines[0].text.startswith("JULIET:")


def test_story_prosody_blends_dialogue_and_adds_chapter_suspense_pauses():
    raw_md = (
        "## Chapter I\n\n"
        "He waited in the dark...\n\n"
        'Suddenly a voice rang out. "Open the door at once!" cried the manager.\n\n'
        "---\n\n"
        "Silence fell over the hallway."
    )
    spoken = (
        "Chapter I.\n\n"
        "He waited in the dark...\n\n"
        'Suddenly a voice rang out. "Open the door at once!" cried the manager.\n\n'
        "Silence fell over the hallway."
    )
    mode, segments = narration_prosody.build_prosody_segments(
        spoken,
        raw_markdown=raw_md,
        style="story",
        base_voice="af_heart",
    )
    assert mode == "story"
    units = [u for seg in segments for u in seg.units]

    chap = next(u for u in units if "Chapter I" in u.text)
    assert chap.kind == "heading"
    assert chap.speed == 0.88
    assert chap.pause_after_ms >= 1000

    suspense = next(u for u in units if "dark..." in u.text)
    assert suspense.kind == "suspense"
    assert suspense.speed <= 0.93
    assert suspense.pause_after_ms >= 480

    dialogue = next(u for u in units if "Open the door" in u.text)
    assert dialogue.voice_blend_with is not None
    assert dialogue.voice_blend_with != "af_heart"
    assert 0.15 <= dialogue.voice_blend_weight <= 0.35
    assert dialogue.speed >= 1.0


def test_prosody_render_preserves_sample_accurate_timings_and_cache_isolation(
    tmp_path: Path, monkeypatch
):
    monkeypatch.setattr("app.core.config.settings.STORAGE_DIR", str(tmp_path))

    class _UnitFakeEngine:
        name = "kokoro-fake"
        sample_rate = 24000
        _voice = "af_heart"
        _lang_code = "a"
        enable_segment_cache = True
        calls = 0

        def synthesize(self, text: str) -> AudioData:
            raise AssertionError("Expected synthesize_units to be invoked for ProsodySegment")

        def synthesize_units(self, units) -> AudioData:
            self.calls += 1
            pcm_parts: list[bytes] = []
            timings: list[ChunkTiming] = []
            cursor = 0.0
            for u in units:
                pb = narration_prosody.pcm_silence_bytes(u.pause_before_ms, self.sample_rate)
                pa = narration_prosody.pcm_silence_bytes(u.pause_after_ms, self.sample_rate)
                # 0.25s synthetic tone per unit
                speech = b"\x01\x00" * (self.sample_rate // 4)
                pb_s = (len(pb) // 2) / self.sample_rate
                pa_s = (len(pa) // 2) / self.sample_rate
                sp_s = (len(speech) // 2) / self.sample_rate
                pcm_parts.extend([pb, speech, pa])
                timings.append(
                    ChunkTiming(
                        text=u.text,
                        start_time=round(cursor + pb_s, 3),
                        end_time=round(cursor + pb_s + sp_s, 3),
                    )
                )
                cursor += pb_s + sp_s + pa_s
            return AudioData(
                pcm=b"".join(pcm_parts),
                sample_rate=self.sample_rate,
                timings=tuple(timings),
            )

    spoken = "Chapter I.\n\nHe stared out the window."
    raw_md = "## Chapter I\n\nHe stared out the window."
    _, segs_story = narration_prosody.build_prosody_segments(
        spoken, raw_markdown=raw_md, style="story", base_voice="af_heart"
    )
    _, segs_std = narration_prosody.build_prosody_segments(
        spoken, raw_markdown=raw_md, style="standard", base_voice="af_heart"
    )
    assert segs_story[0].cache_key_material() != segs_std[0].cache_key_material()

    eng = _UnitFakeEngine()
    out_wav = tmp_path / "story.wav"
    name, dur, timings = audio_file.render_with_timings(
        eng, spoken, out_wav, prosody_segments=segs_story
    )
    assert name == "kokoro-fake"
    assert len(timings) == 2
    # Second sentence must start strictly after Chapter I speech (0.25s) + 1.05s pause!
    assert float(timings[1]["start"]) >= 1.25
    assert dur >= float(timings[1]["end"])
    assert eng.calls == 1

    # Re-rendering identical story segments hits segment_cache v2 cleanly (0 new synth calls)
    audio_file.render_with_timings(
        eng, spoken, tmp_path / "story2.wav", prosody_segments=segs_story
    )
    assert eng.calls == 1

    # Rendering standard style misses story cache and synthesizes with standard pauses
    audio_file.render_with_timings(
        eng, spoken, tmp_path / "std.wav", prosody_segments=segs_std
    )
    assert eng.calls == 2
    assert segment_cache.cache_stats()["entries"] == 2


def test_user_profile_persists_tts_narration_style_and_rejects_invalid(
    client: TestClient,
):
    signup = client.post(
        "/api/auth/signup",
        json={
            "name": "Story Reader",
            "email": "storyreader@example.com",
            "password": "password123",
        },
    )
    assert signup.status_code in (200, 201, 202)
    login = client.post(
        "/api/auth/login",
        data={"username": "storyreader@example.com", "password": "password123"},
    )
    token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    me = client.get("/api/users/me", headers=headers)
    assert me.status_code == 200
    assert me.json()["tts_narration_style"] == "auto"

    for style in ("story", "standard", "auto"):
        patch = client.patch(
            "/api/users/me",
            headers=headers,
            json={"name": "Story Reader", "tts_narration_style": style},
        )
        assert patch.status_code == 200
        assert patch.json()["tts_narration_style"] == style

    bad = client.patch(
        "/api/users/me",
        headers=headers,
        json={"name": "Story Reader", "tts_narration_style": "theatrical"},
    )
    assert bad.status_code == 422


def test_story_em_dash_dialogue_intro_and_curly_quote_lossless_splitting():
    passage = (
        '“Gregor”, somebody called—it was his mother—“it’s quarter to seven. '
        'Didn’t you want to go somewhere?” That gentle voice!'
    )
    mode, segs = narration_prosody.build_prosody_segments(
        passage, raw_markdown=passage, style="story", base_voice="af_heart"
    )
    assert mode == "story"
    units = [u for s in segs for u in s.units]
    joined = " ".join(u.text for u in units)
    assert "Didn’t you want to go somewhere?”" in joined
    assert "That gentle voice!" in joined
    intro = next(u for u in units if "it was his mother—" in u.text)
    assert intro.pause_after_ms <= 200
    follow = next(u for u in units if "quarter to seven." in u.text)
    assert follow.pause_before_ms == 0
    assert follow.voice_blend_with is not None


def test_abbreviations_never_split_and_long_semicolons_get_clause_pause():
    passage = (
        'That’s all been sorted out.” Mrs. Samsa and Grete bent down over their letters as if intent '
        'on continuing with what they were writing; Mr. Samsa saw that the cleaner wanted to start '
        'describing everything in detail but, with outstretched hand, he made it quite clear that she was not to.'
    )
    sents = narration_prosody.split_sentences_lossless(passage)
    assert sents == [
        'That’s all been sorted out.”',
        'Mrs. Samsa and Grete bent down over their letters as if intent on continuing with what they were writing;',
        'Mr. Samsa saw that the cleaner wanted to start describing everything in detail but, with outstretched hand, he made it quite clear that she was not to.',
    ]
    _, segs = narration_prosody.build_prosody_segments(
        passage, raw_markdown=passage, style="story", base_voice="af_heart"
    )
    units = [u for s in segs for u in s.units]
    semi_u = next(u for u in units if u.text.endswith("writing;"))
    assert semi_u.text.startswith("Mrs. Samsa")
    assert semi_u.pause_after_ms == 175
    mr_u = next(u for u in units if u.text.startswith("Mr. Samsa"))
    assert "outstretched hand" in mr_u.text
