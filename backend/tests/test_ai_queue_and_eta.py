"""Tests for global cross-feature AI job queue & moving-average job ETA."""

from __future__ import annotations

import threading
import time

import pytest
from fastapi.testclient import TestClient

from app.services import ai_queue, job_progress


@pytest.fixture(autouse=True)
def _isolated_queue_and_progress():
    ai_queue.reset()
    with job_progress._lock:  # noqa: SLF001
        job_progress._jobs.clear()  # noqa: SLF001
        job_progress._abort_callbacks.clear()  # noqa: SLF001
    yield
    ai_queue.reset()
    with job_progress._lock:  # noqa: SLF001
        job_progress._jobs.clear()  # noqa: SLF001
        job_progress._abort_callbacks.clear()  # noqa: SLF001


def test_ai_queue_serializes_llm_prioritizes_interactive_and_supports_reentrancy():
    order: list[str] = []
    first_entered = threading.Event()
    release_first = threading.Event()
    second_started = threading.Event()
    third_started = threading.Event()

    def _run_first() -> None:
        job_progress.start(101, "Summarizing", total=3)
        with ai_queue.slot("llm", priority=1, label="Summarizing", progress_id=101):
            order.append("first_enter")
            # Same-thread re-entrant acquisition must never deadlock.
            with ai_queue.slot("llm", priority=0, label="Local AI", progress_id=101):
                order.append("first_reentrant")
            first_entered.set()
            assert release_first.wait(timeout=5.0)
            order.append("first_exit")

    def _run_background_second() -> None:
        job_progress.start(102, "Explaining", total=2)
        second_started.set()
        with ai_queue.slot("llm", priority=1, label="Explaining", progress_id=102):
            order.append("bg_second")

    def _run_interactive_third() -> None:
        job_progress.start(103, "Generating diagram", total=2)
        third_started.set()
        with ai_queue.slot("llm", priority=0, label="Designing diagram", progress_id=103):
            order.append("interactive_third")

    t1 = threading.Thread(target=_run_first)
    t1.start()
    assert first_entered.wait(timeout=3.0)

    t2 = threading.Thread(target=_run_background_second)
    t2.start()
    assert second_started.wait(timeout=2.0)

    # Wait briefly until waiter 102 is queued before submitting priority=0 interactive job.
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        p102 = job_progress.get(102)
        if p102 is not None and p102.queued:
            break
        time.sleep(0.01)

    p102 = job_progress.get(102)
    assert p102 is not None and p102.queued is True
    assert p102.queue_position == 1
    assert p102.waiting_for == "Summarizing"

    t3 = threading.Thread(target=_run_interactive_third)
    t3.start()
    assert third_started.wait(timeout=2.0)

    # Interactive job jumps to position #1 ahead of queued background job (#2).
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        p103 = job_progress.get(103)
        if p103 is not None and p103.queued and p103.queue_position == 1:
            break
        time.sleep(0.01)

    assert job_progress.get(103).queue_position == 1
    assert job_progress.get(102).queue_position == 2

    release_first.set()
    t1.join(timeout=5.0)
    t3.join(timeout=5.0)
    t2.join(timeout=5.0)

    assert order == [
        "first_enter",
        "first_reentrant",
        "first_exit",
        "interactive_third",
        "bg_second",
    ]
    assert job_progress.get(102).queued is False
    assert job_progress.get(103).queued is False


def test_ai_queue_cancellation_while_waiting_and_independent_tts_lane():
    holder_ready = threading.Event()
    release_holder = threading.Event()
    cancelled_caught = threading.Event()
    tts_ran_concurrently = threading.Event()

    def _hold_llm() -> None:
        with ai_queue.slot("llm", priority=1, label="Summarizing", progress_id=201):
            holder_ready.set()
            assert release_holder.wait(timeout=5.0)

    def _queued_waiter() -> None:
        job_progress.start(202, "Explaining", total=2)
        try:
            with ai_queue.slot("llm", priority=1, label="Explaining", progress_id=202):
                pass
        except job_progress.JobCancelledError:
            cancelled_caught.set()

    def _tts_slot() -> None:
        with ai_queue.slot("tts", priority=1, label="Generating audio", progress_id=203):
            tts_ran_concurrently.set()

    t_hold = threading.Thread(target=_hold_llm)
    t_hold.start()
    assert holder_ready.wait(timeout=3.0)

    # Independent "tts" lane runs without blocking on "llm".
    t_tts = threading.Thread(target=_tts_slot)
    t_tts.start()
    assert tts_ran_concurrently.wait(timeout=2.0)
    t_tts.join(timeout=2.0)

    t_wait = threading.Thread(target=_queued_waiter)
    t_wait.start()
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        p = job_progress.get(202)
        if p is not None and p.queued:
            break
        time.sleep(0.01)

    # Request cancel on queued job -> must wake immediately while holder still runs.
    assert job_progress.request_cancel(202) is True
    assert cancelled_caught.wait(timeout=2.0)
    t_wait.join(timeout=2.0)

    release_holder.set()
    t_hold.join(timeout=2.0)


def test_job_progress_moving_average_eta_and_status_serialization(client: TestClient):
    # Single-unit and unadvanced jobs omit ETA.
    job_progress.start(301, "Summarizing", total=1)
    assert job_progress.get(301).eta_seconds is None

    job_progress.configure(301, "Generating audio", total=4)
    assert job_progress.get(301).eta_seconds is None

    # Simulate realistic elapsed work on unit 1 & 2, then verify ETA scales down.
    with job_progress._lock:  # noqa: SLF001
        j = job_progress._jobs[301]  # noqa: SLF001
        now = time.monotonic()
        j.work_started_at = now - 2.0
        j.last_unit_at = now - 2.0
    job_progress.advance(301)
    eta_after_1 = job_progress.get(301).eta_seconds
    assert eta_after_1 is not None and eta_after_1 >= 1.0

    # When queued, ETA must suppress cleanly until work resumes.
    prior = job_progress.set_queued(301, 2, "Analyzing images")
    assert prior == "Generating audio"
    assert job_progress.get(301).eta_seconds is None
    job_progress.mark_dequeued(301, prior)
    assert job_progress.get(301).queued is False

    # Re-advance to unit 2 and check finished job clears ETA.
    with job_progress._lock:  # noqa: SLF001
        j = job_progress._jobs[301]  # noqa: SLF001
        now = time.monotonic()
        j.work_started_at = now - 4.0
        j.last_unit_at = now - 2.0
    job_progress.advance(301)
    eta_after_2 = job_progress.get(301).eta_seconds
    assert eta_after_2 is not None and eta_after_2 >= 1.0

    # Verify HTTP serialization through GET /api/files/{id}/status.
    client.post(
        "/api/auth/signup",
        json={"name": "etauser", "email": "etauser@example.com", "password": "supersecret"},
    )
    tok = client.post(
        "/api/auth/login",
        data={"username": "etauser@example.com", "password": "supersecret"},
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {tok}"}

    up = client.post(
        "/api/files/upload",
        headers=headers,
        files={"file": ("notes.txt", b"Alpha. Beta. Gamma. Delta.", "text/plain")},
    )
    assert up.status_code in (200, 201, 202)
    fid = up.json()["id"]

    from app.api import deps
    from app.main import app
    from app.models.processed_content import ProcessedContent

    db_gen = app.dependency_overrides[deps.get_db]()
    db = next(db_gen)
    try:
        pc_id = (
            db.query(ProcessedContent)
            .filter(ProcessedContent.uploaded_file_id == fid)
            .one()
            .id
        )
    finally:
        try:
            next(db_gen)
        except StopIteration:
            pass

    job_progress.start(pc_id, "Generating audio", total=4)
    with job_progress._lock:  # noqa: SLF001
        j = job_progress._jobs[pc_id]  # noqa: SLF001
        now = time.monotonic()
        j.work_started_at = now - 3.0
        j.last_unit_at = now - 3.0
    job_progress.advance(pc_id)

    st = client.get(f"/api/files/{fid}/status", headers=headers).json()
    prog = st["progress"]
    assert prog is not None
    assert prog["determinate"] is True
    assert prog["current"] == 1
    assert prog["total"] == 4
    assert prog["eta_seconds"] is not None and prog["eta_seconds"] >= 1.0
    assert prog["queued"] is False
    assert prog["queue_position"] == 0

    job_progress.set_queued(pc_id, 1, "Summarizing")
    st_q = client.get(f"/api/files/{fid}/status", headers=headers).json()
    assert st_q["progress"]["queued"] is True
    assert st_q["progress"]["queue_position"] == 1
    assert st_q["progress"]["waiting_for"] == "Summarizing"
    assert st_q["progress"]["eta_seconds"] is None
