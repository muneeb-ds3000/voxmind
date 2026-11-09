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


class PodcastDialogueItem(BaseModel):
    speaker: str
    line: str


class PodcastResponse(BaseModel):
    title: str
    dialogue: list[PodcastDialogueItem]
    full_transcript: str


class ConceptMapResponse(BaseModel):
    mermaid: str


class FileSearchResult(BaseModel):
    file_id: int
    filename: str
    matched_field: str
    snippet: str
    created_at: str
