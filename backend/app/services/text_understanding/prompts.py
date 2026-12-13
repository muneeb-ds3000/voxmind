"""Prompt templates for Summarize and Explain (``prompts.py``).

The reference locks the *semantics* of the two features but not the exact
wording, so the prompts are centralized here (brief gap-note 1).

The one hard rule they encode is that the two features pull in **opposite
directions** (§3.4 — they are distinct features, not one with two names):

* **Summarize** makes the content *shorter*. Fewer words than the source, only
  the key points, plainer wording.
* **Explain** makes the content *clearer*, and usually **longer** than the
  source. It unpacks dense sentences, defines terminology, and spells out what
  the text assumes the reader already knows.

Both are asked for **Markdown structure** (headings, bullet points) because the
result is meant to be scanned on screen, not read as a wall of prose. The audio
path strips that formatting first — see ``audio/speech_text.py`` — so the voice
never reads punctuation aloud.

Both also forbid a conversational preamble. Left to itself the model opens with
"Here's a rewrite of the text, using simpler language:", which is noise on screen
and gets spoken in the audio.

Grounding note: Explain expands the material but must not *invent* it. The
instruction is to elaborate on what the text already contains — unpack, define,
give context — never to add outside facts, figures, or claims.
"""

from __future__ import annotations

import re

_OUTLINE_HEADING_RE = re.compile(r"^(#{1,4})\s+(.+?)\s*$")
_OUTLINE_SKIP_RE = re.compile(r"^(?:page\s+\d+|\d+|https?://|www\.)", re.IGNORECASE)


def build_document_outline_anchor(
    text: str,
    *,
    max_headings: int = 14,
    max_chars: int = 440,
) -> str:
    """Deterministically build a compact (~60-110 token) structural roadmap (<3ms).

    Injected into multi-chunk Summarize and Explain prompts so smaller 2B/4B
    models maintain document-wide coherence without an extra LLM call.
    """
    if not text or not text.strip():
        return ""

    headings: list[str] = []
    seen: set[str] = set()
    first_prose = ""

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if not first_prose and len(line) >= 12 and not _OUTLINE_SKIP_RE.match(line):
            first_prose = re.sub(r"^#{1,6}\s+", "", line)[:120]
        m = _OUTLINE_HEADING_RE.match(line)
        cand = ""
        if m:
            cand = m.group(2).strip(" #*_-:")
        elif (
            4 <= len(line) <= 64
            and line.isupper()
            and any(c.isalpha() for c in line)
            and not _OUTLINE_SKIP_RE.match(line)
        ):
            cand = line.title()
        if not cand or _OUTLINE_SKIP_RE.match(cand):
            continue
        norm = cand.lower()
        if norm in seen:
            continue
        seen.add(norm)
        headings.append(cand[:60])
        if len(headings) >= max_headings:
            break

    if not headings:
        return first_prose
    joined = " -> ".join(headings)
    if len(joined) > max_chars:
        joined = joined[: max_chars - 3].rsplit(" -> ", 1)[0].rstrip() + " ..."
    return joined

# Shared tail: keeps the model from narrating what it is about to do.
_NO_PREAMBLE = (
    "Output only the result itself. Do not begin with a sentence describing what "
    "you are doing, and do not add closing remarks."
)

# Shared: what must never be compressed away. Phrased as "load-bearing
# specifics" rather than as a list of technical artifacts, because the app is
# not only for academic and official documents — a novel has no definitions or
# figures, and naming those would push the model to mine a story for dates
# instead of characters and events. Names and "what the text treats as
# important" carry the rule across genres; the closing line tells the model to
# follow the source's own shape rather than a document type we guessed at.
_KEEP_SPECIFICS = (
    "- Keep the specifics that carry the meaning: names, figures, dates, defined "
    "terms, and the distinctions the text draws between similar things. "
    "Generalising these away is what makes a summary useless. Follow the text's "
    "own shape — if it argues a case, keep the argument; if it tells a story, "
    "keep who is involved and what happens."
)

# Summarize (FR-12): shorter than the source, key points only, plain wording.
#
# The length rule is a bound with an explicit override, not a target. Measured
# on Gemma 12B: the previous "about a THIRD, never more than half" produced 0.17
# of the source and dropped 8 of 14 figures — it was trading content for
# brevity. Removing the bound entirely fixed retention but cost structure (0.43
# of the source and no bullets at all: a restructured paraphrase, not a summary).
# Keeping the bound while permitting it to be exceeded gets both.
SUMMARIZE_PROMPT = (
    "Summarize the text below.\n\n"
    "Requirements:\n"
    "- Keep every point a reader would need. Drop only repetition, asides, and "
    "detail whose removal changes nothing.\n"
    f"{_KEEP_SPECIFICS} Never trade one of these away to be shorter.\n"
    "- Subject to that, be concise: aim for roughly a third of the original and "
    "do not exceed half. If everything important will not fit, keep the "
    "information and let it run longer.\n"
    "- Cover the whole text. Do not spend the summary on the opening and "
    "compress everything after it.\n"
    "- The text below is the only factual authority. Add nothing that is not in "
    "it.\n"
    "- Use simple, direct wording; prefer short sentences.\n"
    "- Format it in Markdown so it is easy to scan: `##` headings for each "
    "topic, and `-` bullets for any list of points, findings, types, or steps. "
    "Use a short paragraph instead when the text is too brief to need sections.\n"
    f"- {_NO_PREAMBLE}\n\n"
    "Text:\n{text}"
)

# Reduce step of the map-reduce Summarize path: fold per-chunk summaries of a
# long document into one coherent summary (used only when there are >1 chunks).
COMBINE_SUMMARY_PROMPT = (
    "Below are partial summaries of consecutive sections of one document. "
    "Combine them into a single coherent summary.\n\n"
    "Requirements:\n"
    "- Every section must still be represented. Do not let the earlier sections "
    "crowd out the later ones — a reader should be able to tell what the whole "
    "document covered, not just how it began.\n"
    "- Merge overlapping points; say nothing twice.\n"
    "- Keep the names, figures, dates, and defined terms the partial summaries "
    "kept. They survived one round of compression because they matter.\n"
    "- Keep it shorter than the partial summaries put together, but not at the "
    "cost of dropping a section entirely.\n"
    "- Format it in Markdown with `##` headings for the main topics and `-` "
    "bullet points where several points belong together.\n"
    f"- {_NO_PREAMBLE}\n\n"
    "Partial summaries:\n{parts}"
)

# Explain (FR-13): plain language AND more thorough than the source. Simplifying
# the wording while expanding the substance — the opposite of Summarize.
EXPLAIN_PROMPT = (
    "Explain the text below to someone with no background knowledge of the "
    "subject.\n\n"
    "Requirements:\n"
    "- Use simple, everyday words and short sentences. Avoid jargon; when a "
    "technical term is unavoidable, define it in plain language the first time.\n"
    # "Go into MORE depth" was the wording here, and it is the same vague
    # instruction that made refinement pad: asked for *more*, a model adds words.
    # Naming the operation — surface what the text leaves implicit — gives it
    # something specific to do, and the length follows from the work rather than
    # being the goal.
    "- Make explicit what the text leaves implicit: unpack dense sentences, spell "
    "out the reasoning and the connections between ideas, and state anything it "
    "assumes the reader already knows. The explanation will normally be longer "
    "than the source, but length is a by-product, not the aim.\n"
    f"{_KEEP_SPECIFICS}\n"
    "- Stay grounded in the text. Elaborate on what it says; do not introduce "
    "outside facts, figures, or claims of your own.\n"
    "- Format it in Markdown so it is easy to follow: `##` headings for each "
    "part of the explanation, and `-` bullet points for lists or steps.\n"
    f"- {_NO_PREAMBLE}\n\n"
    "Text:\n{text}"
)

# Refinement (§12.9): the user asks for a change to an existing Summarize/Explain
# output — "make this shorter", "add more detail on tides", "use bullet points".
#
# The load-bearing part is the ORIGINAL SOURCE section. Without it the model edits
# its own previous output in a closed loop, and each round drifts a little further
# from the document until it is confidently describing things the source never
# said. Re-anchoring on the source every turn is what keeps refinement honest.
#
# Earlier instructions are included, but earlier *results* are not: each result was
# replaced by the next one, so only the current version matters. That keeps the
# prompt roughly flat as the conversation grows instead of accumulating whole
# documents.
REFINE_PROMPT = (
    "You are revising a piece of text for a user, one instruction at a time.\n\n"
    "=== ORIGINAL SOURCE (the ground truth, and the material to draw from) ===\n"
    "{source}\n\n"
    "=== CURRENT VERSION (the starting point, not a limit on what may appear) ===\n"
    "{current}\n"
    "{history}"
    "=== THE USER'S NEW INSTRUCTION ===\n"
    "{instruction}\n\n"
    "Requirements:\n"
    "- Return the COMPLETE revised text — not a diff, not a description of "
    "what you changed.\n"
    "- Every fact must come from the original source. Never invent figures, "
    "names, dates, or conclusions.\n"
    "- If the instruction asks for MORE — longer, more detail, more depth, "
    "expand, elaborate — then go back to the ORIGINAL SOURCE and mine it for "
    "substance the current version left out. Real expansion means new "
    "material: sections the short version skipped, with their own `##` "
    "headings where the source supports them; specifics, examples, and "
    "distinctions the source makes but the current version omitted. Restating "
    "existing sentences at greater length, adding qualifiers, or appending a "
    "sentence to each existing paragraph is NOT expansion — do not do it. The "
    "result should teach the reader something the current version did not.\n"
    "- For any other instruction — shorter, simpler, adding a specific element, "
    "or changing tone/shape — apply ONLY what was asked and keep existing "
    "sections concise unless explicitly asked to expand.\n"
    "- NEVER extrapolate from outside knowledge. If an aspect requested by the "
    "user (such as cons, metrics, or examples) is NOT in the ORIGINAL SOURCE, "
    "state plainly that the source does not contain it (or include only what "
    "the source supports) instead of inventing points.\n"
    "- Use Markdown: `##` headings and `-` bullets.\n"
    f"- {_NO_PREAMBLE}"
)

# Rendered into REFINE_PROMPT's {history} slot when the thread has earlier turns.
REFINE_HISTORY_HEADER = (
    "\n=== EARLIER INSTRUCTIONS IN THIS CONVERSATION (oldest first; their "
    "outputs have already been superseded by the current version) ===\n"
)


# --------------------------------------------------------------------------- #
# Parameterized Prompt Builders (Universal Profiles & Adjustable Depth)
# --------------------------------------------------------------------------- #
def _summary_word_budget(
    source_words: int,
    detail_level: str,
    profile: str,
) -> tuple[int, int, int]:
    """Return ``(low, high, hard_max)`` target summary word bounds from source size."""
    w = max(1, source_words)
    is_exec = profile == "executive_tldr"

    if w < 80:
        scale_map = {
            "concise": (
                max(15, round(w * (0.15 if is_exec else 0.18))),
                max(25, round(w * (0.25 if is_exec else 0.30))),
                max(32, round(w * 0.40)),
            ),
            "balanced": (
                max(28, round(w * 0.35)),
                max(42, round(w * 0.50)),
                max(55, round(w * 0.65)),
            ),
            "detailed": (
                max(45, round(w * 0.60)),
                max(65, round(w * 0.78)),
                max(75, w),
            ),
            "complete": (
                max(60, round(w * 0.80)),
                max(80, w),
                max(90, round(w * 1.10)),
            ),
        }
        return scale_map.get(detail_level, scale_map["balanced"])

    if detail_level == "concise":
        low_cap, high_cap = (180, 280) if is_exec else (260, 420)
        low_r, high_r = (0.12, 0.18) if is_exec else (0.15, 0.22)
        low = min(low_cap, max(45, round(w * low_r)))
        high = min(high_cap, max(low + 25, round(w * high_r)))
    elif detail_level == "detailed":
        low = min(1200, max(240, round(w * 0.60)))
        high = min(1800, max(low + 90, round(w * 0.75)))
    elif detail_level == "complete":
        low = min(1600, max(320, round(w * 0.80)))
        high = min(2600, max(low + 120, round(w * 1.00)))
    else:  # balanced
        low_cap, high_cap = (320, 480) if is_exec else (600, 900)
        low_r, high_r = (0.22, 0.30) if is_exec else (0.35, 0.45)
        low = min(low_cap, max(110, round(w * low_r)))
        high = min(high_cap, max(low + 50, round(w * high_r)))

    hard_max = max(high, round(high * 1.15))
    return low, high, hard_max


def _summarize_rules(
    profile: str,
    detail_level: str,
    format_style: str,
    source_words: int,
    *,
    word_budget_override: tuple[int, int, int] | None = None,
) -> tuple[str, str, str, str]:
    """Build non-contradictory ``(profile_goal, specifics, length, format)`` rules."""
    profile_instructions = {
        "structured_clean": (
            "Goal: Clean, reorganize, and structure the document into a cohesive topic-by-topic summary.\n"
            "- Repair choppy fragments or formatting artifacts and group related ideas cleanly under topic headings.\n"
            "- Cover the whole document proportionally (beginning, middle, and end) at the target depth below."
        ),
        "executive_tldr": (
            "Goal: Produce a sharp, high-impact Executive Brief (TL;DR) for busy readers.\n"
            "- Start immediately with a single-line `**Bottom Line:** <one-sentence core thesis or outcome>`.\n"
            "- Follow ONLY with top-tier findings, pivotal outcomes, central conclusions, or main arc.\n"
            "- Deliberately skip background setup, minor subplots, anecdotes, and procedural filler."
        ),
        "comprehensive_notes": (
            "Goal: Generate exhaustive, in-depth study and research notes.\n"
            "- Preserve all factual specifics: formulas, metrics, dates, names, definitions, technical distinctions, and citations.\n"
            "- Never compress away technical substance or nuance. Organize into deep hierarchical sections."
        ),
        "action_takeaways": (
            "Goal: Extract actionable takeaways, concrete decisions, practical rules, and key outcomes.\n"
            "- Group items cleanly by relevance (`## High-Priority Takeaways`, `## Key Decisions & Rules`, `## Next Steps & Lessons`).\n"
            "- If the source is narrative, historical, or literary without explicit to-dos, extract pivotal decisions, turning-point consequences, and thematic lessons grounded in the text—never invent tasks."
        ),
        "qa_concepts": (
            "Goal: Transform the document into a high-yield Question-and-Answer study review.\n"
            "- Convert every important concept, event, argument, or distinction into an explicit question-and-answer pair.\n"
            "- Make each answer self-contained, accurate, and grounded directly in the text."
        ),
    }

    low, high, hard_max = (
        word_budget_override
        if word_budget_override is not None
        else _summary_word_budget(source_words, detail_level, profile)
    )
    pct_ratios = {"concise": 0.15, "balanced": 0.35, "detailed": 0.60, "complete": 0.80}
    low_ratio = pct_ratios.get(detail_level, 0.35)
    show_pct = word_budget_override is None and (source_words * low_ratio) <= (high * 1.15)
    detail_instructions = {
        "concise": (
            f"- Length: High compression{' (~15–22% of original)' if show_pct else ''}. "
            f"STRICT TARGET: ~{low}–{high} words (do NOT exceed {hard_max} words)."
        ),
        "balanced": (
            f"- Length: Balanced coverage{' (~35–45% of original)' if show_pct else ''}. "
            f"STRICT TARGET: ~{low}–{high} words (do NOT exceed {hard_max} words)."
        ),
        "detailed": (
            f"- Length: Thorough coverage{' (~60–75% of original)' if show_pct else ''}. "
            f"TARGET: ~{low}–{high} words (stay under {hard_max} words). "
            "Retain key nuances, examples, and major sections."
        ),
        "complete": (
            f"- Length: Complete coverage{' (~80–100% full detail)' if show_pct else ''}. "
            f"TARGET: ~{low}–{high} words. "
            "Retain every concept, section, definition, and key example without dropping topics."
        ),
    }

    if detail_level == "concise":
        specifics_rule = (
            "- Brevity priority: Retain only the essential core names, headline figures, or pivotal outcomes; "
            "aggressively cut secondary names, minor examples, and subplots so you stay within the strict word budget."
        )
    else:
        specifics_rule = _KEEP_SPECIFICS

    if profile == "qa_concepts":
        format_rule = (
            "- Format (STRICT Q&A STRUCTURE): Write EVERY point strictly as a question heading "
            "`### Q: <specific question>?` immediately followed by `**A:** <direct, concise answer>`. "
            "Do NOT output unlabelled paragraphs or loose bullet lists outside Q&A pairs."
        )
    elif profile == "action_takeaways":
        format_rule = (
            "- Format (STRICT CHECKLIST STRUCTURE): Use `##` headings and concise `-` bullet points "
            "formatted as `- [ ] **Takeaway / Action:** concise grounded impact or reason`. "
            "Do NOT write multi-sentence prose paragraphs."
        )
    elif format_style == "bullets":
        format_rule = (
            "- Format (STRICT BULLETS ONLY): Structure exclusively with `##` topic headings and concise `-` bullet points "
            "(1–2 short sentences max per bullet, e.g. `- **Point:** ...`). "
            "STRICT RULE: Do NOT write multi-sentence prose paragraphs anywhere."
        )
    elif format_style == "paragraphs":
        format_rule = (
            "- Format (STRICT NARRATIVE PROSE ONLY): Structure strictly with `##` topic headings and flowing, cohesive narrative paragraphs "
            "with smooth transitions. STRICT RULE: Do NOT use bullet points (`-`, `*`), checkboxes (`- [ ]`), or numbered lists anywhere."
        )
    else:  # hybrid
        format_rule = (
            "- Format (MIXED BRIEF + BULLETS): Under each `##` topic heading, write a brief 1–2 sentence introductory paragraph, "
            "followed by concise `-` bullet points for supporting facts, examples, or sub-points."
        )

    p_inst = profile_instructions.get(profile, profile_instructions["structured_clean"])
    d_inst = detail_instructions.get(detail_level, detail_instructions["balanced"])
    return p_inst, specifics_rule, d_inst, format_rule


def build_summarize_prompt(
    text: str,
    profile: str = "structured_clean",
    detail_level: str = "balanced",
    format_style: str = "hybrid",
    *,
    source_words: int | None = None,
    word_budget: tuple[int, int, int] | None = None,
    outline_anchor: str | None = None,
    chunk_index: int | None = None,
    total_chunks: int | None = None,
) -> str:
    """Construct a tailored summarization prompt based on user-chosen profile and parameters."""
    words = source_words if source_words is not None else len(text.split())
    p_inst, specifics_rule, d_inst, f_inst = _summarize_rules(
        profile, detail_level, format_style, words, word_budget_override=word_budget
    )
    chunk_context = ""
    if chunk_index is not None and total_chunks is not None and total_chunks > 1:
        chunk_context = (
            f"- Section scope: You are summarizing part {chunk_index} of {total_chunks} of one document. "
            "Focus strictly on this part's new substance without re-introducing earlier parts.\n"
        )
    outline_line = (
        f"Document structure overview: {outline_anchor.strip()}\n\n"
        if outline_anchor and outline_anchor.strip()
        else ""
    )
    return (
        "You are an expert document analyst and writer.\n\n"
        f"{p_inst}\n\n"
        f"{outline_line}"
        "Requirements:\n"
        f"{specifics_rule}\n"
        f"{d_inst}\n"
        f"{f_inst}\n"
        f"{chunk_context}"
        "- The text below is the only factual authority. Add no outside claims or fabricated facts.\n"
        f"- {_NO_PREAMBLE}\n\n"
        f"Text:\n{text}"
    )


def build_combine_summary_prompt(
    parts: str,
    profile: str = "structured_clean",
    detail_level: str = "balanced",
    format_style: str = "hybrid",
    *,
    source_words: int | None = None,
) -> str:
    """Build a reduce-step combine prompt preserving the user's chosen style, length, and format."""
    words = source_words if source_words is not None else len(parts.split())
    p_inst, specifics_rule, d_inst, f_inst = _summarize_rules(
        profile, detail_level, format_style, words
    )
    return (
        "Below are partial summaries of consecutive sections of one document. "
        "Synthesize them into a SINGLE coherent summary that strictly obeys the style, length, and format requirements below.\n\n"
        f"{p_inst}\n\n"
        "Requirements:\n"
        "- Cover the whole document proportionally (beginning, middle, and end) so early sections never crowd out later ones.\n"
        "- Merge overlapping points and eliminate repetition.\n"
        "- Synthesize and distill the partial summaries into a cohesive overview—do NOT copy every bullet or minor detail verbatim.\n"
        "- Pace coverage across all sections so you finish cleanly within the word budget with a complete ending covering the final section (never trail off mid-sentence).\n"
        f"{specifics_rule}\n"
        f"{d_inst}\n"
        f"{f_inst}\n"
        "- Do not invent any facts or claims absent from the partial summaries.\n"
        f"- {_NO_PREAMBLE}\n\n"
        f"Partial summaries:\n{parts}"
    )


def build_intermediate_merge_prompt(
    parts: str,
    *,
    target_words: int,
    detail_level: str = "balanced",
) -> str:
    """Build a compact intermediate tree-reduce merge prompt that enforces strict shrinkage."""
    low = max(120, int(target_words * 0.72))
    high = max(low + 40, int(target_words))
    hard_max = max(high + 30, int(high * 1.15))
    keep_note = (
        "Preserve all essential characters, events, technical terms, definitions, and outcomes concisely."
        if detail_level in ("detailed", "complete")
        else "Keep only key events, core concepts, names, and decisive outcomes; eliminate redundancy and examples."
    )
    return (
        "You are consolidating consecutive section summaries into shorter working notes for a final synthesis.\n\n"
        "Requirements:\n"
        f"- STRICT COMPRESSION TARGET: Write ~{low}–{high} words total (HARD LIMIT: do NOT exceed {hard_max} words). "
        "Your output MUST be substantially shorter than the input partial summaries.\n"
        "- Format strictly with `##` topic headings and tight `-` bullets (1 short sentence per bullet).\n"
        f"- {keep_note}\n"
        "- Ground every claim strictly in the partial summaries below without adding outside facts.\n"
        f"- {_NO_PREAMBLE}\n\n"
        f"Partial summaries:\n{parts}"
    )


def build_explain_prompt(
    text: str,
    profile: str = "intuitive_analogies",
    complexity: str = "beginner",
    *,
    chunk_index: int | None = None,
    total_chunks: int | None = None,
    outline_anchor: str | None = None,
    previous_tail: str | None = None,
) -> str:
    """Construct a tailored explanation prompt with distinct structure per style."""
    profile_instructions = {
        "intuitive_analogies": (
            "Goal: Demystify complex concepts or dense passages using plain language, real-world examples, and everyday analogies.\n"
            "- Explain ideas primarily in warm, approachable prose paragraphs (avoid dry bullet lists).\n"
            "- For every key idea, abstract mechanism, or character/thematic tension, add a highlighted analogy block:\n"
            "  `> **Analogy:** <concrete, relatable everyday comparison>`\n"
            "- Format strictly with `##` topic headings, readable prose paragraphs, and `> **Analogy:**` callouts."
        ),
        "step_by_step": (
            "Goal: Explain the material step by step as a clear, sequential cause-and-effect progression.\n"
            "- Break the process, argument, mechanism, or sequence of events into explicit numbered stages using headings:\n"
            "  `### Step 1: <Stage Title>` -> explain what happens, why it triggers the next step, and what changes.\n"
            "  `### Step 2: <Stage Title>`, and so on in logical chronological or causal order.\n"
            "- Finish with a short `## Quick Flow Summary` showing the end-to-end chain (`Stage 1 -> Stage 2 -> ...`).\n"
            "- STRICT RULE: Follow the sequential `### Step N:` structure instead of generic unordered topic bullets."
        ),
        "technical_deep_dive": (
            "Goal: Provide a rigorous technical deep dive and analytical breakdown of the source material.\n"
            "- Unpack underlying mechanisms, structural logic, implicit assumptions, trade-offs, edge cases, and failure modes.\n"
            "- Structure the response strictly into these three sections:\n"
            "  `## Core Mechanism & Structure`\n"
            "  `## Implicit Logic, Trade-Offs & Nuances`\n"
            "  `## Key Terms & Distinctions` (formatted as a Markdown table: `| Term / Concept | Meaning in Context | Why It Matters |`)."
        ),
        "business_impact": (
            "Goal: Explain the real-world significance, business impact, and practical value of the material.\n"
            "- Organize cleanly under `## Strategic Relevance`, `## Stakeholders & Outcomes`, and `## Risks & Opportunities`.\n"
            "- Translate abstract or technical points into concrete implications grounded in the text."
        ),
    }

    complexity_instructions = {
        "beginner": (
            "- Audience: A newcomer with no prior background in this domain. "
            "Use short, clear sentences and everyday words; define every specialized term in plain language the first time it appears, and spell out background context the author assumed."
        ),
        "intermediate": (
            "- Audience: A learner with basic background knowledge. "
            "Skip basic dictionary definitions of familiar words and focus clearly on how components interact, why decisions follow, and practical application."
        ),
        "advanced": (
            "- Audience: A domain specialist. "
            "Preserve formal terminology, precision, subtle distinctions, edge cases, and caveats without oversimplifying concepts."
        ),
    }

    p_inst = profile_instructions.get(profile, profile_instructions["intuitive_analogies"])
    c_inst = complexity_instructions.get(complexity, complexity_instructions["beginner"])
    chunk_note = ""
    if chunk_index is not None and total_chunks is not None and total_chunks > 1:
        chunk_note = (
            f"- Multi-part continuity: You are explaining part {chunk_index} of {total_chunks} of one document. "
            "Dive straight into this section's material without a document-wide introduction or premature final wrap-up.\n"
        )
    outline_line = (
        f"Document structure overview: {outline_anchor.strip()}\n\n"
        if outline_anchor and outline_anchor.strip()
        else ""
    )
    tail_section = (
        "Previously explained (continue smoothly from here without repeating or re-introducing):\n"
        f"\"\"\"\n{previous_tail.strip()}\n\"\"\"\n\n"
        if previous_tail and previous_tail.strip()
        else ""
    )

    return (
        "You are an expert educator and clear communicator.\n\n"
        f"{p_inst}\n\n"
        f"{outline_line}"
        "Requirements:\n"
        "- Make explicit what the text leaves implicit: unpack dense sentences and spell out the reasoning and connections between ideas.\n"
        f"{_KEEP_SPECIFICS}\n"
        f"{c_inst}\n"
        f"{chunk_note}"
        "- Grounding: Draw exclusively from the substance of the text. Do not invent facts, figures, or external claims.\n"
        f"- {_NO_PREAMBLE}\n\n"
        f"{tail_section}"
        f"Text:\n{text}"
    )
