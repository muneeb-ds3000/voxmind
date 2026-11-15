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
def build_summarize_prompt(
    text: str,
    profile: str = "structured_clean",
    detail_level: str = "balanced",
    format_style: str = "hybrid",
) -> str:
    """Construct a tailored summarization prompt based on user-chosen profile and parameters."""
    profile_instructions = {
        "structured_clean": (
            "Goal: Clean, reorganize, and structure the text into an immaculate, fully comprehensive document.\n"
            "- Resolve fragmented bullets, choppy OCR lines, scattered tables, and diagram references into smooth, logical paragraphs and clearly grouped topics.\n"
            "- Synthesize and explain the full content—including code concepts, architecture, formulas, and specifics—without omitting topics or sections.\n"
            "- Fix awkward formatting into a polished, professional document outline with clear headings."
        ),
        "executive_tldr": (
            "Goal: Produce a concise, high-impact Executive Brief for decision-makers.\n"
            "- Focus exclusively on bottom-line findings, core conclusions, key metrics, and strategic implications.\n"
            "- Omit procedural background and tangential explanations; deliver maximum insight in minimum reading time."
        ),
        "comprehensive_notes": (
            "Goal: Generate exhaustive, in-depth study and research notes.\n"
            "- Preserve all factual specifics: formulas, metrics, dates, names, definitions, technical distinctions, and citations.\n"
            "- Never compress away technical substance or nuance. Organize into deep hierarchical sections."
        ),
        "action_takeaways": (
            "Goal: Extract actionable takeaways, key decisions, and recommendations.\n"
            "- Highlight concrete actions, next steps, policy implications, or practical rules of thumb.\n"
            "- Group by priority with action-oriented phrasing."
        ),
        "qa_concepts": (
            "Goal: Transform the document into a high-yield Question-and-Answer review format.\n"
            "- For each major concept, frame a clear conceptual question (`### Q: ...`) followed by a precise, comprehensive answer (`**A:** ...`).\n"
            "- Cover fundamental principles, definitions, problem-solving, and applications."
        ),
    }

    detail_instructions = {
        "concise": "- Length: High compression (~20% of original text). Focus only on top-tier essentials.",
        "balanced": "- Length: Balanced coverage (~35-45% of original text). Thorough yet concise.",
        "detailed": "- Length: Thorough coverage (~60-70% of original text). Retain comprehensive detail and nuance.",
        "complete": "- Length: Complete coverage (100% full detail). Retain 100% of the concepts, sections, definitions, code logic/principles, and specific examples from the original text without dropping any topics—restructure, organize, and clean up choppy formatting into an immaculate, fully comprehensive document.",
    }

    format_instructions = {
        "hybrid": "- Format: Use `##` headings for main topics, brief introductory sentences, and `-` bullets for specifics, lists, and metrics.",
        "bullets": "- Format: Structure predominantly with `##` headings and concise `-` bullet points for rapid visual scanning.",
        "paragraphs": "- Format: Structure with `##` headings and flowing, cohesive narrative paragraphs with smooth transitions.",
    }

    p_inst = profile_instructions.get(profile, profile_instructions["structured_clean"])
    d_inst = detail_instructions.get(detail_level, detail_instructions["balanced"])
    f_inst = format_instructions.get(format_style, format_instructions["hybrid"])

    return (
        f"You are an expert document analyst and writer.\n\n"
        f"{p_inst}\n\n"
        f"Requirements:\n"
        f"{_KEEP_SPECIFICS}\n"
        f"{d_inst}\n"
        f"{f_inst}\n"
        f"- The text below is the only factual authority. Add no outside claims or fabricated facts.\n"
        f"- {_NO_PREAMBLE}\n\n"
        f"Text:\n{text}"
    )


def build_explain_prompt(
    text: str,
    profile: str = "intuitive_analogies",
    complexity: str = "beginner",
) -> str:
    """Construct a tailored explanation prompt based on user-chosen style and complexity."""
    profile_instructions = {
        "intuitive_analogies": (
            "Goal: Demystify complex concepts using plain language, real-world examples, and everyday analogies.\n"
            "- When encountering dense terminology or abstract ideas, illustrate them with an intuitive metaphor.\n"
            "- Break down intimidating concepts into relatable, visual mental models without sounding patronizing."
        ),
        "step_by_step": (
            "Goal: Provide a sequential, procedural explanation of the mechanisms, workflows, or processes.\n"
            "- Explain how things work step by step: input to output, cause to effect, or problem to solution.\n"
            "- Number the stages clearly (`1. ...`, `2. ...`) and describe the mechanics of each phase."
        ),
        "technical_deep_dive": (
            "Goal: Provide a rigorous technical deep dive for engineers, researchers, or specialists.\n"
            "- Analyze underlying architecture, system design, algorithmic logic, trade-offs, and failure modes.\n"
            "- Discuss edge cases, prerequisites, performance characteristics, and practical implementation concerns."
        ),
        "business_impact": (
            "Goal: Explain the real-world significance, business impact, and practical value of the material.\n"
            "- Focus on why this matters, who is impacted, potential risks or opportunities, and cost/benefit considerations.\n"
            "- Translate technical statements into tangible outcomes and strategic relevance."
        ),
    }

    complexity_instructions = {
        "beginner": "- Audience: A reader with no prior background in this domain. Define all essential terms simply.",
        "intermediate": "- Audience: A practitioner or learner with basic background knowledge. Focus on mechanisms and application.",
        "advanced": "- Audience: A domain specialist. Maintain technical precision, formal terminology, and conceptual rigor.",
    }

    p_inst = profile_instructions.get(profile, profile_instructions["intuitive_analogies"])
    c_inst = complexity_instructions.get(complexity, complexity_instructions["beginner"])

    return (
        f"You are an expert educator and technical communicator.\n\n"
        f"{p_inst}\n\n"
        f"Requirements:\n"
        f"- Make explicit what the text leaves implicit: unpack dense sentences and explain the logic and connections between ideas.\n"
        f"{_KEEP_SPECIFICS}\n"
        f"{c_inst}\n"
        f"- Grounding: Draw exclusively from the substance of the text. Do not invent facts, figures, or external claims.\n"
        f"- Format in Markdown using `##` headings and `-` bullet points so the explanation is clean and structured.\n"
        f"- {_NO_PREAMBLE}\n\n"
        f"Text:\n{text}"
    )
