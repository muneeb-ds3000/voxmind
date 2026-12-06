"""Pydantic schemas for parameterized text understanding (Summarize & Explain)."""

from __future__ import annotations

from enum import Enum
from pydantic import BaseModel, Field


class SummarizeProfile(str, Enum):
    STRUCTURED_CLEAN = "structured_clean"
    EXECUTIVE_TLDR = "executive_tldr"
    COMPREHENSIVE_NOTES = "comprehensive_notes"
    ACTION_TAKEAWAYS = "action_takeaways"
    QA_CONCEPTS = "qa_concepts"


class DetailLevel(str, Enum):
    CONCISE = "concise"
    BALANCED = "balanced"
    DETAILED = "detailed"
    COMPLETE = "complete"


class FormatStyle(str, Enum):
    HYBRID = "hybrid"
    BULLETS = "bullets"
    PARAGRAPHS = "paragraphs"


class ExplainProfile(str, Enum):
    INTUITIVE_ANALOGIES = "intuitive_analogies"
    STEP_BY_STEP = "step_by_step"
    TECHNICAL_DEEP_DIVE = "technical_deep_dive"
    BUSINESS_IMPACT = "business_impact"


class ComplexityLevel(str, Enum):
    BEGINNER = "beginner"
    INTERMEDIATE = "intermediate"
    ADVANCED = "advanced"


class SummarizeRequest(BaseModel):
    profile: str = Field(
        default=SummarizeProfile.STRUCTURED_CLEAN.value,
        description="Summary profile/intent (e.g. structured_clean, executive_tldr, comprehensive_notes, action_takeaways, qa_concepts)",
    )
    detail_level: str = Field(
        default=DetailLevel.BALANCED.value,
        description="Detail and depth level: concise (~15-22%), balanced (~35-45%), detailed (~60-75%), complete (80-100% legacy alias)",
    )
    format_style: str = Field(
        default=FormatStyle.HYBRID.value,
        description="Output format: hybrid (headings + prose + bullets), bullets, or paragraphs",
    )


class ExplainRequest(BaseModel):
    profile: str = Field(
        default=ExplainProfile.INTUITIVE_ANALOGIES.value,
        description="Explanation profile (e.g. intuitive_analogies, step_by_step, technical_deep_dive, business_impact)",
    )
    complexity: str = Field(
        default=ComplexityLevel.BEGINNER.value,
        description="Target audience complexity level: beginner, intermediate, advanced",
    )
    page_start: int | None = Field(
        default=None,
        ge=1,
        description="Optional 1-based start page/slide to explain.",
    )
    page_end: int | None = Field(
        default=None,
        ge=1,
        description="Optional 1-based inclusive end page/slide to explain.",
    )
    section_headings: list[str] | None = Field(
        default=None,
        max_length=50,
        description="Optional Markdown section headings to explain instead of whole document.",
    )
