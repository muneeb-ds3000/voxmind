"""Tests for the refinement conversation (§12.9).

Covers the three things that make it correct rather than merely working:

* the thread is **per (document, mode)** — summary and explanation are separate
  conversations, and one must never leak into the other;
* every prompt **re-anchors on the original source**, because editing only the
  previous output lets the model drift off the document;
* prompt growth is **bounded** — earlier instructions are replayed, earlier
  results are not.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.tiers import reset_tier_cache
from app.models.enums import OutputMode
from app.services.text_understanding import refine as refine_service

PASSWORD = "supersecret"


@pytest.fixture(autouse=True)
def _tmp_storage(monkeypatch, tmp_path):
    monkeypatch.setattr(settings, "STORAGE_DIR", str(tmp_path / "storage"))


@pytest.fixture(autouse=True)
def _reset_tier():
    reset_tier_cache()
    yield
    reset_tier_cache()


def _force_tier(monkeypatch, tier: str) -> None:
    monkeypatch.setattr(settings, "TIER_OVERRIDE", tier)
    reset_tier_cache()


def _register(client: TestClient, email: str) -> dict[str, str]:
    client.post(
        "/api/auth/signup",
        json={"name": "Refiner", "email": email, "password": PASSWORD},
    )
    token = client.post(
        "/api/auth/login", data={"username": email, "password": PASSWORD}
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _uploaded_txt(client: TestClient, headers, text: str) -> int:
    r = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("doc.txt", text.encode(), "text/plain")},
    )
    return r.json()["id"]


def _seed_summary(client, headers, monkeypatch, fid: int, summary: str) -> None:
    """Generate a summary through the real endpoint with the model faked out."""
    from app.services.text_understanding import summarize as summarize_service

    monkeypatch.setattr(summarize_service, "summarize_text", lambda text, tier, **kw: summary)
    r = client.post(f"/api/files/{fid}/summarize", headers=headers)
    assert r.status_code == 200, r.text


# --------------------------------------------------------------------------- #
# Prompt construction — the grounding and bounding rules
# --------------------------------------------------------------------------- #
def test_prompt_always_includes_the_original_source():
    """Without the source the model edits its own output in a closed loop."""
    prompt = refine_service.build_prompt(
        source="Tides are driven by gravitational forces.",
        current="## Tides\n\n- Predictable",
        instruction="add more detail",
        prior_instructions=[],
    )
    assert "Tides are driven by gravitational forces." in prompt
    assert "ORIGINAL SOURCE" in prompt
    assert "add more detail" in prompt


def test_first_turn_has_no_history_section():
    prompt = refine_service.build_prompt(
        source="s", current="c", instruction="i", prior_instructions=[]
    )
    assert "EARLIER INSTRUCTIONS" not in prompt


def test_prior_instructions_are_replayed_in_order():
    prompt = refine_service.build_prompt(
        source="s",
        current="c",
        instruction="use bullet points",
        prior_instructions=["make it shorter", "add detail on tides"],
    )
    assert "EARLIER INSTRUCTIONS" in prompt
    assert prompt.index("make it shorter") < prompt.index("add detail on tides")
    assert "use bullet points" in prompt


def test_history_is_capped_and_says_how_many_were_omitted(monkeypatch):
    """Growth must stay bounded as a thread gets long."""
    monkeypatch.setattr(settings, "REFINE_MAX_HISTORY_TURNS", 3)
    prompt = refine_service.build_prompt(
        source="s",
        current="c",
        instruction="latest",
        prior_instructions=[f"instruction {n}" for n in range(1, 11)],
    )
    # Cap of 3 over 10 instructions keeps 8/9/10 and omits the first 7.
    assert "instruction 7" not in prompt      # oldest dropped
    assert "instruction 10" in prompt         # newest kept
    assert "7 earlier instruction(s) omitted" in prompt
    # Numbering reflects the true position, so the model sees 8, 9, 10 — not 1, 2, 3.
    assert "8. instruction 8" in prompt


def test_long_source_is_truncated_to_the_anchor_budget(monkeypatch):
    monkeypatch.setattr(settings, "REFINE_SOURCE_ANCHOR_CHARS", 100)
    prompt = refine_service.build_prompt(
        source="x" * 5000, current="c", instruction="i", prior_instructions=[]
    )
    assert "source truncated for length" in prompt
    assert len(prompt) < 2000


def test_prompt_does_not_grow_with_the_number_of_turns():
    """Only instructions accumulate — never the superseded results."""
    short = refine_service.build_prompt(
        source="s" * 500, current="c" * 500, instruction="i", prior_instructions=["a"]
    )
    long = refine_service.build_prompt(
        source="s" * 500,
        current="c" * 500,
        instruction="i",
        prior_instructions=[f"instruction number {n}" for n in range(10)],
    )
    # 9 extra short instructions, not 9 extra documents.
    assert len(long) - len(short) < 500


# --------------------------------------------------------------------------- #
# Tier gating — Tier C cannot follow instructions at all
# --------------------------------------------------------------------------- #
def test_refine_unavailable_on_tier_d():
    from app.core.tiers.tier import Tier

    assert refine_service.refine_available(Tier.A) is True
    assert refine_service.refine_available(Tier.B) is True
    assert refine_service.refine_available(Tier.C) is True
    assert refine_service.refine_available(Tier.D) is False
    assert refine_service.refine_available(Tier.BELOW_MIN) is False


def test_refine_endpoint_rejects_tier_d(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "D")
    headers = _register(client, "tierd@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady and reliable.")
    _seed_summary(client, headers, monkeypatch, fid, "- Wind is steady.")

    r = client.post(
        f"/api/files/{fid}/refine/summarize",
        headers=headers,
        json={"instruction": "make it shorter"},
    )
    assert r.status_code == 400
    assert "tier" in r.json()["detail"].lower()


def test_thread_reports_unavailable_with_a_reason_on_tier_d(
    client: TestClient, monkeypatch
):
    """The UI needs to disable the box and explain why, not discover it on submit."""
    _force_tier(monkeypatch, "D")
    headers = _register(client, "tierd2@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady and reliable.")

    body = client.get(f"/api/files/{fid}/refine/summarize", headers=headers).json()
    assert body["available"] is False
    assert body["reason"]


# --------------------------------------------------------------------------- #
# Threads, baselines, and history
# --------------------------------------------------------------------------- #
def test_refine_records_a_baseline_then_the_turn(client: TestClient, monkeypatch):
    """turn 0 is the original output, so the timeline shows where it began."""
    _force_tier(monkeypatch, "A")
    headers = _register(client, "thread@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady. Tides are predictable.")
    _seed_summary(client, headers, monkeypatch, fid, "## Original\n\n- Wind is steady.")

    monkeypatch.setattr(
        refine_service, "refine_text", lambda **kw: "## Shorter\n\n- Wind."
    )
    r = client.post(
        f"/api/files/{fid}/refine/summarize",
        headers=headers,
        json={"instruction": "make it shorter"},
    )
    assert r.status_code == 200, r.text

    thread = client.get(f"/api/files/{fid}/refine/summarize", headers=headers).json()
    assert [t["turn_index"] for t in thread["turns"]] == [0, 1]
    assert thread["turns"][0]["instruction"] is None          # baseline
    assert "Original" in thread["turns"][0]["result"]
    assert thread["turns"][1]["instruction"] == "make it shorter"
    assert thread["current"] == "## Shorter\n\n- Wind."       # promoted to live column


def test_summary_and_explanation_threads_are_independent(
    client: TestClient, monkeypatch
):
    _force_tier(monkeypatch, "A")
    headers = _register(client, "twothreads@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady. Tides are predictable.")
    _seed_summary(client, headers, monkeypatch, fid, "summary v1")

    monkeypatch.setattr(refine_service, "refine_text", lambda **kw: "summary v2")
    client.post(
        f"/api/files/{fid}/refine/summarize",
        headers=headers,
        json={"instruction": "shorter"},
    )

    explain_thread = client.get(
        f"/api/files/{fid}/refine/explain", headers=headers
    ).json()
    assert explain_thread["turns"] == []      # untouched by the summary conversation


def test_refine_before_generating_returns_400(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    headers = _register(client, "nothing@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady and reliable enough.")

    r = client.post(
        f"/api/files/{fid}/refine/summarize",
        headers=headers,
        json={"instruction": "make it shorter"},
    )
    assert r.status_code == 400
    assert "nothing to refine" in r.json()["detail"].lower()


def test_full_text_cannot_be_refined(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    headers = _register(client, "fulltext@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady and reliable enough.")

    r = client.post(
        f"/api/files/{fid}/refine/full_text",
        headers=headers,
        json={"instruction": "make it shorter"},
    )
    assert r.status_code == 400


def test_clearing_the_thread_keeps_the_current_text(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    headers = _register(client, "clear@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady. Tides are predictable.")
    _seed_summary(client, headers, monkeypatch, fid, "summary v1")
    monkeypatch.setattr(refine_service, "refine_text", lambda **kw: "summary v2")
    client.post(
        f"/api/files/{fid}/refine/summarize",
        headers=headers,
        json={"instruction": "shorter"},
    )

    assert (
        client.delete(f"/api/files/{fid}/refine/summarize", headers=headers).status_code
        == 204
    )
    thread = client.get(f"/api/files/{fid}/refine/summarize", headers=headers).json()
    assert thread["turns"] == []
    assert thread["current"] == "summary v2"   # the text itself survives


# --------------------------------------------------------------------------- #
# Ownership + validation
# --------------------------------------------------------------------------- #
def test_another_users_file_is_404_not_403(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    alice = _register(client, "alice_r@x.com")
    fid = _uploaded_txt(client, alice, "Coastal wind is steady and reliable enough.")
    bob = _register(client, "bob_r@x.com")

    assert client.get(f"/api/files/{fid}/refine/summarize", headers=bob).status_code == 404
    assert (
        client.post(
            f"/api/files/{fid}/refine/summarize",
            headers=bob,
            json={"instruction": "shorter"},
        ).status_code
        == 404
    )


def test_refine_requires_auth(client: TestClient):
    assert client.get("/api/files/1/refine/summarize").status_code == 401


@pytest.mark.parametrize("instruction", ["", "   "])
def test_blank_instruction_is_rejected(client: TestClient, monkeypatch, instruction):
    _force_tier(monkeypatch, "A")
    headers = _register(client, f"blank{len(instruction)}@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady and reliable enough.")
    r = client.post(
        f"/api/files/{fid}/refine/summarize",
        headers=headers,
        json={"instruction": instruction},
    )
    assert r.status_code == 422


def test_overlong_instruction_is_rejected(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    headers = _register(client, "toolong@x.com")
    fid = _uploaded_txt(client, headers, "Coastal wind is steady and reliable enough.")
    r = client.post(
        f"/api/files/{fid}/refine/summarize",
        headers=headers,
        json={"instruction": "x" * (settings.REFINE_MAX_INSTRUCTION_CHARS + 1)},
    )
    assert r.status_code == 422


# --------------------------------------------------------------------------- #
# Service-level guards
# --------------------------------------------------------------------------- #
def test_refine_text_refuses_tier_d_directly():
    from app.core.tiers.tier import Tier

    with pytest.raises(refine_service.RefineNotAvailableError):
        refine_service.refine_text(
            source="s",
            current="c",
            instruction="i",
            prior_instructions=[],
            tier=Tier.D,
            mode=OutputMode.SUMMARIZE,
        )


def test_refine_text_requires_something_to_refine():
    from app.core.tiers.tier import Tier

    with pytest.raises(ValueError):
        refine_service.refine_text(
            source="s",
            current="   ",
            instruction="i",
            prior_instructions=[],
            tier=Tier.A,
            mode=OutputMode.SUMMARIZE,
        )


# --------------------------------------------------------------------------- #
# Restore — append, never truncate
# --------------------------------------------------------------------------- #
def _thread_with_two_refinements(client, headers, monkeypatch):
    fid = _uploaded_txt(client, headers, "Coastal wind is steady. Tides are predictable.")
    _seed_summary(client, headers, monkeypatch, fid, "BASELINE text")
    for n, text in ((1, "VERSION ONE"), (2, "VERSION TWO")):
        monkeypatch.setattr(
            refine_service, "refine_text", lambda _t=text, **kw: _t
        )
        r = client.post(
            f"/api/files/{fid}/refine/summarize",
            headers=headers,
            json={"instruction": f"change {n}"},
        )
        assert r.status_code == 200, r.text
    return fid


def test_restore_appends_a_turn_and_keeps_everything_after_it(
    client: TestClient, monkeypatch
):
    """Going back must not destroy the versions that came after."""
    _force_tier(monkeypatch, "A")
    headers = _register(client, "restore@x.com")
    fid = _thread_with_two_refinements(client, headers, monkeypatch)

    r = client.post(f"/api/files/{fid}/refine/summarize/restore/1", headers=headers)
    assert r.status_code == 200, r.text
    thread = r.json()

    # 0 baseline, 1 VERSION ONE, 2 VERSION TWO, 3 = the restore.
    assert [t["turn_index"] for t in thread["turns"]] == [0, 1, 2, 3]
    restore = thread["turns"][3]
    assert restore["restored_from_turn_index"] == 1
    assert restore["instruction"] is None          # nobody typed anything
    assert restore["result"] == "VERSION ONE"
    assert thread["current"] == "VERSION ONE"      # promoted to the live column
    # The version that was superseded is still there.
    assert thread["turns"][2]["result"] == "VERSION TWO"


def test_restoring_the_baseline_works(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    headers = _register(client, "restorebase@x.com")
    fid = _thread_with_two_refinements(client, headers, monkeypatch)

    thread = client.post(
        f"/api/files/{fid}/refine/summarize/restore/0", headers=headers
    ).json()
    assert thread["current"] == "BASELINE text"
    assert thread["turns"][-1]["restored_from_turn_index"] == 0


def test_restore_is_not_replayed_to_the_model_as_an_instruction(
    client: TestClient, monkeypatch
):
    """A restore has no instruction, so it must not enter the prompt history.

    Recording it as a synthetic "Restored version 1" string would be fed back to
    the model as if the user had asked for it.
    """
    _force_tier(monkeypatch, "A")
    headers = _register(client, "restoreprompt@x.com")
    fid = _thread_with_two_refinements(client, headers, monkeypatch)
    client.post(f"/api/files/{fid}/refine/summarize/restore/1", headers=headers)

    seen: dict = {}

    def capture(**kw):
        seen.update(kw)
        return "AFTER RESTORE"

    monkeypatch.setattr(refine_service, "refine_text", capture)
    client.post(
        f"/api/files/{fid}/refine/summarize",
        headers=headers,
        json={"instruction": "now shorten it"},
    )

    assert seen["prior_instructions"] == ["change 1", "change 2"]
    assert all("estor" not in i for i in seen["prior_instructions"])


def test_restore_unknown_turn_is_404(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    headers = _register(client, "restore404@x.com")
    fid = _thread_with_two_refinements(client, headers, monkeypatch)
    assert (
        client.post(
            f"/api/files/{fid}/refine/summarize/restore/99", headers=headers
        ).status_code
        == 404
    )


def test_restore_another_users_file_is_404(client: TestClient, monkeypatch):
    _force_tier(monkeypatch, "A")
    alice = _register(client, "alice_res@x.com")
    fid = _thread_with_two_refinements(client, alice, monkeypatch)
    bob = _register(client, "bob_res@x.com")
    assert (
        client.post(
            f"/api/files/{fid}/refine/summarize/restore/1", headers=bob
        ).status_code
        == 404
    )


def test_restore_works_on_tier_d_even_though_refining_does_not(
    client: TestClient, monkeypatch
):
    """Tier D cannot create refinements, but navigating an existing thread needs
    no model — so history stays usable rather than becoming read-only dead weight."""
    _force_tier(monkeypatch, "A")
    headers = _register(client, "restoretierd@x.com")
    fid = _thread_with_two_refinements(client, headers, monkeypatch)

    _force_tier(monkeypatch, "D")
    r = client.post(f"/api/files/{fid}/refine/summarize/restore/1", headers=headers)
    assert r.status_code == 200
    body = r.json()
    assert body["current"] == "VERSION ONE"
    assert body["available"] is False      # but no NEW refinements here
    assert body["reason"]


# --------------------------------------------------------------------------- #
# Manual editing — the user's own edits, not the model's
# --------------------------------------------------------------------------- #
def test_editing_a_summary_records_a_turn_and_promotes_it(client: TestClient, monkeypatch):
    """A hand edit joins the same version history a refinement would.

    One thread, not two: the live text has a single history, and "who changed
    this" is answerable from it.
    """
    auth = _register(client, "edit-a@example.com")
    _force_tier(monkeypatch, "A")
    fid = _uploaded_txt(client, auth, "Body text for the document.")
    _seed_summary(client, auth, monkeypatch, fid, "Original summary.")

    r = client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={"mode": "summarize", "text": "My own wording."},
    )
    assert r.status_code == 200, r.text
    assert r.json()["summary"] == "My own wording."

    thread = client.get(f"/api/files/{fid}/refine/summarize", headers=auth).json()
    instructions = [turn["instruction"] for turn in thread["turns"]]
    assert instructions[0] is None                     # baseline: the pre-edit text
    assert instructions[-1] == "(edited by hand)"
    assert thread["turns"][0]["result"] == "Original summary."


def test_editing_full_text_writes_straight_through(client: TestClient, monkeypatch):
    """Full text has no refinement thread, so an edit simply replaces it."""
    auth = _register(client, "edit-b@example.com")
    _force_tier(monkeypatch, "A")
    fid = _uploaded_txt(client, auth, "Original body.")

    r = client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={"mode": "full_text", "text": "Corrected body."},
    )
    assert r.status_code == 200, r.text
    assert r.json()["extracted_text"] == "Corrected body."


def test_editing_something_not_generated_yet_is_409(client: TestClient, monkeypatch):
    """Nothing to edit — and this must not become a back door for authoring one."""
    auth = _register(client, "edit-c@example.com")
    _force_tier(monkeypatch, "A")
    fid = _uploaded_txt(client, auth, "Body text.")

    r = client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={"mode": "summarize", "text": "Invented summary."},
    )
    assert r.status_code == 409


def test_blank_edit_is_rejected(client: TestClient, monkeypatch):
    auth = _register(client, "edit-d@example.com")
    _force_tier(monkeypatch, "A")
    fid = _uploaded_txt(client, auth, "Body text.")
    _seed_summary(client, auth, monkeypatch, fid, "Original summary.")

    r = client.patch(
        f"/api/files/{fid}/content",
        headers=auth,
        json={"mode": "summarize", "text": "   "},
    )
    assert r.status_code in (409, 422)


def test_editing_another_users_file_is_404(client: TestClient, monkeypatch):
    auth_a = _register(client, "edit-owner@example.com")
    _force_tier(monkeypatch, "A")
    fid = _uploaded_txt(client, auth_a, "Body text.")
    _seed_summary(client, auth_a, monkeypatch, fid, "Original summary.")
    auth_b = _register(client, "edit-other@example.com")

    r = client.patch(
        f"/api/files/{fid}/content",
        headers=auth_b,
        json={"mode": "summarize", "text": "Theirs."},
    )
    assert r.status_code == 404
