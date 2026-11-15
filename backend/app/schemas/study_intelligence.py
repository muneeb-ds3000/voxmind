"""Pydantic schemas for study intelligence, interactive document Q&A, and cross-file search."""

from __future__ import annotations

from typing import Any
from pydantic import BaseModel, Field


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
