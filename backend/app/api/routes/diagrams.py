"""Multi-diagram & standalone Diagram Studio workspace CRUD endpoints."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import load_only

from app.api.deps import CurrentUser, DbSession
from app.core.tiers import Tier, get_active_tier
from app.crud import file as file_crud
from app.models.diagram import Diagram
from app.models.processed_content import ProcessedContent
from app.models.uploaded_file import UploadedFile
from app.schemas.diagram import (
    DiagramCreateRequest,
    DiagramDetail,
    DiagramDuplicateRequest,
    DiagramPreviewNode,
    DiagramSummary,
    DiagramUpdateRequest,
)
from app.schemas.study_intelligence import (
    DiagramGenerateRequest,
    DiagramGenerateResponse,
    DiagramSketchRecognizeRequest,
    DiagramSketchRecognizeResponse,
    DiagramStudioState,
)
from app.services import ai_queue, job_progress, study_intelligence
from app.services.audio import narration_prefs
from app.services.models import registry
from app.services.models.errors import ModelUnavailableError

router = APIRouter(prefix="/diagrams", tags=["diagrams"])

MAX_DIAGRAM_STUDIO_BYTES = 6_000_000


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _not_found() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="Diagram not found.",
    )


def _ensure_study_ai_available() -> Tier:
    tier = get_active_tier().tier
    if not study_intelligence.study_ai_available(tier):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=study_intelligence.STUDY_AI_UNAVAILABLE_MESSAGE,
        )
    return tier


def extract_preview_nodes(state_dict: dict) -> list[DiagramPreviewNode]:
    """Return up to 24 compact coordinates/shapes for thumbnail previews."""
    flow = state_dict.get("flow") if isinstance(state_dict, dict) else None
    raw_nodes = flow.get("nodes") if isinstance(flow, dict) else None
    if not isinstance(raw_nodes, list):
        return []

    out: list[DiagramPreviewNode] = []
    for idx, node in enumerate(raw_nodes[:24]):
        if not isinstance(node, dict):
            continue
        pos = node.get("position") if isinstance(node.get("position"), dict) else {}
        x = pos.get("x")
        y = pos.get("y")
        fx = float(x) if isinstance(x, (int, float)) else (idx % 3) * 200.0
        fy = float(y) if isinstance(y, (int, float)) else (idx // 3) * 120.0
        w = node.get("width")
        h = node.get("height")
        fw = float(w) if isinstance(w, (int, float)) and w > 4 else 140.0
        fh = float(h) if isinstance(h, (int, float)) and h > 4 else 72.0
        out.append(
            DiagramPreviewNode(
                x=fx,
                y=fy,
                w=fw,
                h=fh,
                shape=str(node.get("shape") or "process")[:32],
                color=str(node.get("color") or "slate")[:24],
            )
        )
    return out


def _parse_state(raw_json: str) -> DiagramStudioState:
    try:
        parsed = json.loads(raw_json)
        if isinstance(parsed, dict):
            return DiagramStudioState.model_validate(parsed)
    except Exception:
        pass
    return DiagramStudioState()


def _serialize_and_validate_state(state: DiagramStudioState) -> tuple[dict, str, int, int]:
    data = state.model_dump()
    data["updated_at"] = _utcnow().isoformat()
    serialized = json.dumps(data)
    if len(serialized.encode("utf-8")) > MAX_DIAGRAM_STUDIO_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Diagram workspace exceeds the 6 MB limit.",
        )
    flow = data.get("flow") or {}
    nodes = flow.get("nodes") if isinstance(flow.get("nodes"), list) else []
    edges = flow.get("edges") if isinstance(flow.get("edges"), list) else []
    return data, serialized, len(nodes), len(edges)


def _to_summary(row: Diagram, filename: str | None) -> DiagramSummary:
    try:
        state_dict = json.loads(row.state_json)
    except json.JSONDecodeError:
        state_dict = {}
    return DiagramSummary(
        id=row.id,
        file_id=row.file_id,
        filename=filename,
        title=row.title,
        diagram_type=row.diagram_type,
        node_count=row.node_count,
        edge_count=row.edge_count,
        ai_generated=bool(row.ai_generated),
        preview_nodes=extract_preview_nodes(state_dict),
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _to_detail(row: Diagram, filename: str | None) -> DiagramDetail:
    summary = _to_summary(row, filename)
    state = _parse_state(row.state_json)
    if not state.title:
        state.title = row.title
    return DiagramDetail(**summary.model_dump(), state=state)


def _lookup_filename(db: DbSession, file_id: int | None) -> str | None:
    if file_id is None:
        return None
    row = db.scalar(select(UploadedFile.original_filename).where(UploadedFile.id == file_id))
    return str(row) if row is not None else None


def sync_legacy_diagrams_for_user(
    db: DbSession,
    user_id: int,
    file_id: int | None = None,
) -> None:
    """Idempotently import any pre-existing per-document `diagram_studio` JSON once."""
    existing_file_ids = set(
        db.scalars(
            select(Diagram.file_id).where(
                Diagram.user_id == user_id,
                Diagram.file_id.is_not(None),
            )
        ).all()
    )

    stmt = (
        select(UploadedFile, ProcessedContent)
        .join(ProcessedContent, ProcessedContent.uploaded_file_id == UploadedFile.id)
        .options(
            load_only(
                ProcessedContent.id,
                ProcessedContent.uploaded_file_id,
                ProcessedContent.narration_labels,
            )
        )
        .where(UploadedFile.user_id == user_id)
    )
    if file_id is not None:
        stmt = stmt.where(UploadedFile.id == file_id)

    changed = False
    for uf, pc in db.execute(stmt).all():
        if uf.id in existing_file_ids:
            continue
        labels_dict = narration_prefs.load_labels(pc)
        if labels_dict.get("diagram_studio_migrated"):
            continue
        legacy = labels_dict.get("diagram_studio")
        if not isinstance(legacy, dict):
            continue
        try:
            state = DiagramStudioState.model_validate(legacy)
        except Exception:
            continue
        wb_els = state.whiteboard.elements if state.whiteboard else []
        if len(state.flow.nodes) == 0 and len(wb_els) == 0:
            continue

        title = (state.title or Path(uf.original_filename).stem or "Untitled Diagram").strip()[:160]
        state.title = title
        _, serialized, node_cnt, edge_cnt = _serialize_and_validate_state(state)
        row = Diagram(
            user_id=user_id,
            file_id=uf.id,
            title=title,
            diagram_type=(state.diagram_type or "architecture")[:40],
            node_count=node_cnt,
            edge_count=edge_cnt,
            state_json=serialized,
            ai_generated=bool(state.ai_generated),
        )
        db.add(row)
        labels_dict["diagram_studio_migrated"] = True
        narration_prefs.save_labels(pc, labels_dict)
        db.add(pc)
        changed = True

    if changed:
        db.commit()


@router.get(
    "",
    response_model=list[DiagramSummary],
    summary="List saved Diagram Studio workspaces",
)
def list_diagrams_endpoint(
    current_user: CurrentUser,
    db: DbSession,
    file_id: int | None = Query(default=None),
    scope: Literal["all", "standalone", "linked"] = Query(default="all"),
    q: str | None = Query(default=None, max_length=120),
) -> list[DiagramSummary]:
    sync_legacy_diagrams_for_user(db, current_user.id, file_id=file_id)

    stmt = (
        select(Diagram, UploadedFile.original_filename)
        .outerjoin(UploadedFile, UploadedFile.id == Diagram.file_id)
        .where(Diagram.user_id == current_user.id)
    )
    if file_id is not None:
        stmt = stmt.where(Diagram.file_id == file_id)
    elif scope == "standalone":
        stmt = stmt.where(Diagram.file_id.is_(None))
    elif scope == "linked":
        stmt = stmt.where(Diagram.file_id.is_not(None))

    if q and q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(Diagram.title.ilike(like) | Diagram.diagram_type.ilike(like))

    stmt = stmt.order_by(Diagram.updated_at.desc(), Diagram.id.desc())
    rows = db.execute(stmt).all()
    return [_to_summary(row, fname) for row, fname in rows]


@router.post(
    "",
    response_model=DiagramDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Create and save a new Diagram Studio workspace",
)
def create_diagram_endpoint(
    payload: DiagramCreateRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramDetail:
    linked_filename: str | None = None
    if payload.file_id is not None:
        uf = file_crud.get_file_for_user(db, current_user.id, payload.file_id)
        if uf is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Referenced document not found.",
            )
        linked_filename = uf.original_filename

    clean_title = payload.title.strip() or (
        Path(linked_filename).stem if linked_filename else "Untitled Diagram"
    )
    state = payload.state or DiagramStudioState(
        diagram_type=payload.diagram_type,
        title=clean_title,
    )
    state.title = clean_title
    state.diagram_type = (payload.diagram_type or state.diagram_type or "architecture")[:40]
    _, serialized, node_cnt, edge_cnt = _serialize_and_validate_state(state)

    row = Diagram(
        user_id=current_user.id,
        file_id=payload.file_id,
        title=clean_title[:160],
        diagram_type=state.diagram_type,
        node_count=node_cnt,
        edge_count=edge_cnt,
        state_json=serialized,
        ai_generated=bool(state.ai_generated),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return _to_detail(row, linked_filename)


@router.post(
    "/recognize-sketch",
    response_model=DiagramSketchRecognizeResponse,
    summary="Identify a hand-drawn diagram sketch using local vision AI (standalone or linked)",
)
def recognize_standalone_sketch_endpoint(
    payload: DiagramSketchRecognizeRequest,
    current_user: CurrentUser,
) -> DiagramSketchRecognizeResponse:
    _ = current_user
    tier = _ensure_study_ai_available()
    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot("llm", priority=0, label="Recognizing diagram sketch"),
        ):
            recognized = study_intelligence.recognize_diagram_sketch(
                payload.image_base64,
                tier=tier,
            )
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return DiagramSketchRecognizeResponse.model_validate(recognized)


@router.post(
    "/generate",
    response_model=DiagramGenerateResponse,
    summary="Generate a standalone structured diagram from a prompt via local AI",
)
def generate_standalone_diagram_endpoint(
    payload: DiagramGenerateRequest,
    current_user: CurrentUser,
) -> DiagramGenerateResponse:
    _ = current_user
    if not payload.prompt.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Describe the diagram you would like to generate.",
        )
    tier = _ensure_study_ai_available()
    fast_mode = registry.fast_mode_for_user(current_user)
    try:
        with (
            registry.fast_mode_scope(fast_mode),
            ai_queue.slot("llm", priority=0, label="Generating diagram"),
        ):
            generated = study_intelligence.generate_structured_diagram(
                "",
                diagram_type=payload.diagram_type,
                custom_prompt=payload.prompt,
                direction=payload.direction,
                tier=tier,
            )
    except job_progress.JobCancelledError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except ModelUnavailableError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc

    return DiagramGenerateResponse.model_validate(generated)


@router.get(
    "/{diagram_id}",
    response_model=DiagramDetail,
    summary="Retrieve a saved Diagram Studio workspace",
)
def get_diagram_detail_endpoint(
    diagram_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramDetail:
    row = db.scalar(
        select(Diagram).where(
            Diagram.id == diagram_id,
            Diagram.user_id == current_user.id,
        )
    )
    if row is None:
        raise _not_found()
    return _to_detail(row, _lookup_filename(db, row.file_id))


@router.put(
    "/{diagram_id}",
    response_model=DiagramDetail,
    summary="Update or rename a saved Diagram Studio workspace",
)
def update_diagram_endpoint(
    diagram_id: int,
    payload: DiagramUpdateRequest,
    current_user: CurrentUser,
    db: DbSession,
) -> DiagramDetail:
    row = db.scalar(
        select(Diagram).where(
            Diagram.id == diagram_id,
            Diagram.user_id == current_user.id,
        )
    )
    if row is None:
        raise _not_found()

    if payload.file_id is not None and payload.file_id != row.file_id:
        uf = file_crud.get_file_for_user(db, current_user.id, payload.file_id)
        if uf is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Referenced document not found.",
            )
        row.file_id = uf.id

    state = payload.state if payload.state is not None else _parse_state(row.state_json)
    if payload.title is not None:
        clean_title = payload.title.strip() or row.title
        row.title = clean_title[:160]
        state.title = row.title
    elif payload.state is not None and payload.state.title.strip():
        row.title = payload.state.title.strip()[:160]

    if payload.diagram_type is not None:
        row.diagram_type = payload.diagram_type.strip()[:40] or row.diagram_type
        state.diagram_type = row.diagram_type
    elif payload.state is not None and payload.state.diagram_type:
        row.diagram_type = payload.state.diagram_type[:40]

    _, serialized, node_cnt, edge_cnt = _serialize_and_validate_state(state)
    row.state_json = serialized
    row.node_count = node_cnt
    row.edge_count = edge_cnt
    row.ai_generated = bool(state.ai_generated)
    row.updated_at = _utcnow()

    db.add(row)
    db.commit()
    db.refresh(row)
    return _to_detail(row, _lookup_filename(db, row.file_id))


@router.post(
    "/{diagram_id}/duplicate",
    response_model=DiagramDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Duplicate a saved Diagram Studio workspace",
)
def duplicate_diagram_endpoint(
    diagram_id: int,
    current_user: CurrentUser,
    db: DbSession,
    payload: DiagramDuplicateRequest | None = None,
) -> DiagramDetail:
    src = db.scalar(
        select(Diagram).where(
            Diagram.id == diagram_id,
            Diagram.user_id == current_user.id,
        )
    )
    if src is None:
        raise _not_found()

    copy_title = (
        payload.title.strip()
        if payload and payload.title and payload.title.strip()
        else f"{src.title} (Copy)"
    )[:160]
    state = _parse_state(src.state_json)
    state.title = copy_title
    _, serialized, node_cnt, edge_cnt = _serialize_and_validate_state(state)

    dup = Diagram(
        user_id=current_user.id,
        file_id=src.file_id,
        title=copy_title,
        diagram_type=src.diagram_type,
        node_count=node_cnt,
        edge_count=edge_cnt,
        state_json=serialized,
        ai_generated=src.ai_generated,
    )
    db.add(dup)
    db.commit()
    db.refresh(dup)
    return _to_detail(dup, _lookup_filename(db, dup.file_id))


@router.delete(
    "/{diagram_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a saved Diagram Studio workspace",
)
def delete_diagram_endpoint(
    diagram_id: int,
    current_user: CurrentUser,
    db: DbSession,
) -> Response:
    row = db.scalar(
        select(Diagram).where(
            Diagram.id == diagram_id,
            Diagram.user_id == current_user.id,
        )
    )
    if row is None:
        raise _not_found()

    # Ensure deleting the last migrated diagram for a file doesn't trigger re-import
    if row.file_id is not None:
        uf = file_crud.get_file_for_user(db, current_user.id, row.file_id)
        if uf and uf.processed_content is not None:
            labels_dict = narration_prefs.load_labels(uf.processed_content)
            if not labels_dict.get("diagram_studio_migrated"):
                labels_dict["diagram_studio_migrated"] = True
                narration_prefs.save_labels(uf.processed_content, labels_dict)
                db.add(uf.processed_content)

    db.delete(row)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
