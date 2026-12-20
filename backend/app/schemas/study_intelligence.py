"""Pydantic schemas for study intelligence, interactive document Q&A, and cross-file search."""

from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field, field_validator

from app.services.svg_sanitize import sanitize_svg_markup


class DocumentChatRequest(BaseModel):
    message: str = Field(..., min_length=1, description="User question about the document")
    history: list[dict[str, str]] = Field(default_factory=list, description="Prior conversation turns")


class DocumentChatResponse(BaseModel):
    answer: str
    citations: list[str] = Field(default_factory=list)


class FlashcardItem(BaseModel):
    front: str
    back: str
    tag: str = "Concept"


class QuizItem(BaseModel):
    question: str
    options: list[str]
    correct_index: int
    explanation: str


class StudyPackRequest(BaseModel):
    num_cards: int = Field(default=5, ge=1, le=15, description="Number of flashcards to generate")
    num_quiz: int = Field(default=5, ge=1, le=15, description="Number of retention quiz questions to generate")
    avoid_items: list[str] = Field(default_factory=list, description="Prior card fronts or questions to avoid repeating")


class StudyPackResponse(BaseModel):
    flashcards: list[FlashcardItem]
    quiz: list[QuizItem]
    is_fallback: bool = False
    progress: dict | None = None


class ConceptMapRequest(BaseModel):
    force: bool = False


class StudyPackProgressUpdate(BaseModel):
    card_index: int | None = None
    rating: str | None = None  # "again" | "hard" | "good" | "easy"
    quiz_index: int | None = None
    selected_index: int | None = None
    is_correct: bool | None = None
    reset_progress: bool = False


class CodeStudyRequest(BaseModel):
    code: str
    language: str | None = None
    action: str = "explain"  # "explain" | "flowchart"


class CodeStudyResponse(BaseModel):
    action: str
    explanation: str | None = None
    mermaid: str | None = None


class PodcastDialogueItem(BaseModel):
    speaker: str
    line: str
    start_time: float | None = None
    end_time: float | None = None


class PodcastRequest(BaseModel):
    depth: str = Field(default="quick", description="Podcast depth: 'quick' | 'comprehensive' | 'custom'")
    selected_topics: list[str] = Field(default_factory=list, description="Specific topics or section headings to cover")
    duo: str = Field(default="bella_michael", description="Voice duo identifier: 'bella_michael' | 'heart_adam' | 'nicole_sky' | 'adam_michael'")


class PodcastResponse(BaseModel):
    title: str
    dialogue: list[PodcastDialogueItem]
    full_transcript: str
    has_audio: bool = False
    audio_url: str | None = None
    duration_seconds: float = 0.0
    duo: str = "bella_michael"
    depth: str = "quick"


class DocumentHeadingsResponse(BaseModel):
    headings: list[str]


class ConceptMapResponse(BaseModel):
    mermaid: str


class FileSearchResult(BaseModel):
    file_id: int
    filename: str
    matched_field: str
    snippet: str
    created_at: str


DiagramNodeShape = Literal[
    "process",
    "decision",
    "database",
    "terminal",
    "class",
    "note",
]
DiagramNodeColor = Literal[
    "blue",
    "mint",
    "amber",
    "coral",
    "purple",
    "slate",
]


class DiagramNodeSpec(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    label: str = Field(default="", max_length=2000)
    subtitle: str = Field(default="", max_length=2000)
    shape: DiagramNodeShape = "process"
    shape_id: str | None = Field(default=None, max_length=120)
    color: DiagramNodeColor = "slate"
    width: float | None = Field(default=None, gt=0, le=50000)
    height: float | None = Field(default=None, gt=0, le=50000)
    position: dict[str, float] | None = None
    parent_id: str | None = Field(default=None, max_length=64)
    custom_svg: str | None = Field(default=None, max_length=48000)
    custom_viewbox: str | None = Field(default=None, max_length=64)
    image_data: str | None = Field(default=None, max_length=2_500_000)
    style_props: dict[str, Any] | None = None
    z_index: int | None = None
    locked: bool | None = None

    @field_validator("custom_svg", mode="after")
    @classmethod
    def _sanitize_custom_svg(cls, value: str | None) -> str | None:
        return sanitize_svg_markup(value)


class DiagramEdgeSpec(BaseModel):
    id: str = Field(..., min_length=1, max_length=64)
    source: str = Field(..., min_length=1, max_length=64)
    target: str = Field(..., min_length=1, max_length=64)
    source_handle: str | None = Field(default=None, max_length=64)
    target_handle: str | None = Field(default=None, max_length=64)
    label: str = Field(default="", max_length=80)
    style: Literal["solid", "dashed"] = "solid"
    edge_type: Literal["smoothstep", "default", "straight", "step"] = "smoothstep"
    animated: bool = False
    style_props: dict[str, Any] | None = None
    z_index: int | None = None
    locked: bool | None = None


class DiagramFlowState(BaseModel):
    nodes: list[DiagramNodeSpec] = Field(default_factory=list)
    edges: list[DiagramEdgeSpec] = Field(default_factory=list)
    direction: Literal["TB", "LR"] = "TB"
    background: dict[str, Any] | None = None


class DiagramWhiteboardState(BaseModel):
    elements: list[dict[str, Any]] = Field(default_factory=list)
    app_state: dict[str, Any] = Field(default_factory=dict)


class DiagramStudioState(BaseModel):
    active_engine: Literal["flow", "whiteboard"] = "flow"
    diagram_type: str = "architecture"
    title: str = ""
    flow: DiagramFlowState = Field(default_factory=DiagramFlowState)
    whiteboard: DiagramWhiteboardState = Field(default_factory=DiagramWhiteboardState)
    updated_at: str | None = None
    ai_generated: bool = False


class DiagramGenerateRequest(BaseModel):
    diagram_type: Literal["auto", "flowchart", "architecture", "class", "concept", "sequence"] = (
        "auto"
    )
    prompt: str = Field(default="", max_length=1200)
    direction: Literal["TB", "LR"] = "TB"
    use_document_context: bool | None = None


class DiagramGenerateResponse(BaseModel):
    title: str
    diagram_type: str
    flow: DiagramFlowState
    is_fallback: bool = False


class DiagramSketchRecognizeRequest(BaseModel):
    image_base64: str = Field(..., min_length=32, max_length=1_500_000)


class DiagramSketchRecognizeResponse(BaseModel):
    guessed_name: str = Field(default="Custom Shape", max_length=120)
    search_keywords: list[str] = Field(default_factory=list)
    suggested_shape_ids: list[str] = Field(default_factory=list)
    reconstructed_svg: str | None = Field(default=None, max_length=8000)

    @field_validator("reconstructed_svg", mode="after")
    @classmethod
    def _sanitize_reconstructed_svg(cls, value: str | None) -> str | None:
        return sanitize_svg_markup(value)
