"""Pydantic schemas for Document Collections & cross-document Copilot Q&A."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field


class CollectionCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    color: str = Field(default="#4F46E5", max_length=32)
    description: str | None = Field(default=None, max_length=500)


class CollectionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    color: str | None = Field(default=None, max_length=32)
    description: str | None = Field(default=None, max_length=500)


class CollectionRead(BaseModel):
    id: int
    name: str
    color: str
    description: str | None = None
    file_count: int = 0
    created_at: datetime


class FileCollectionAssign(BaseModel):
    collection_id: int | None = None


class BulkCollectionAssign(BaseModel):
    file_ids: list[int] = Field(..., min_length=1, max_length=200)
    collection_id: int | None = None


class CollectionChatMessage(BaseModel):
    role: str
    content: str


class CollectionChatRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=2000)
    history: list[CollectionChatMessage] = Field(default_factory=list)


class CollectionCitation(BaseModel):
    file_id: int
    filename: str
    page_number: int | None = None
    snippet: str = ""


class CollectionChatResponse(BaseModel):
    answer: str
    citations: list[CollectionCitation] = Field(default_factory=list)
    model: str
    doc_count: int
