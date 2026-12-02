"""Pydantic schemas for multi-diagram & standalone Diagram Studio management."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field

from app.schemas.study_intelligence import DiagramStudioState


class DiagramPreviewNode(BaseModel):
    x: float
    y: float
    w: float
    h: float
    shape: str = "process"
    color: str = "slate"


class DiagramSummary(BaseModel):
    id: int
    file_id: int | None = None
    filename: str | None = None
    title: str
    diagram_type: str
    node_count: int
    edge_count: int
    ai_generated: bool = False
    preview_nodes: list[DiagramPreviewNode] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class DiagramDetail(DiagramSummary):
    state: DiagramStudioState


class DiagramCreateRequest(BaseModel):
    title: str = Field(default="Untitled Diagram", max_length=160)
    file_id: int | None = None
    diagram_type: str = Field(default="architecture", max_length=40)
    state: DiagramStudioState | None = None


class DiagramUpdateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=160)
    diagram_type: str | None = Field(default=None, max_length=40)
    file_id: int | None = None
    state: DiagramStudioState | None = None


class DiagramDuplicateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=160)
