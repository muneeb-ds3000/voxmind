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
    "- For any other instruction — shorter, simpler, a different tone or "
    "shape — change what was asked and leave the rest of the text intact.\n"
    "- If the instruction cannot be followed from the source alone, return the "
    "text with whatever part of the instruction you can honour, and say nothing "
    "about the rest.\n"
    "- Use Markdown: `##` headings and `-` bullets.\n"
    f"- {_NO_PREAMBLE}"
)

# Rendered into REFINE_PROMPT's {history} slot when the thread has earlier turns.
REFINE_HISTORY_HEADER = (
    "\n=== EARLIER INSTRUCTIONS IN THIS CONVERSATION (oldest first; their "
    "outputs have already been superseded by the current version) ===\n"
)
