"""Model provisioning / first-run setup (Impl. Ref. §7.1–7.4).

Turns the documented install flow into code: detect hardware (already done in
``core.tiers``) → offer the **installable tiers** (the detected tier and every
lighter one; heavier tiers are blocked because a model larger than RAM cannot
load) → persist the user's choice → download **only that tier's model weights**
(Ollama pull / Hugging Face snapshot / direct URL, with resume + checksum) →
report readiness, guiding any pip/system prerequisites the app cannot install
for itself.

Scope decision (v1): the download manager fetches model **weights** and pulls
Ollama models; it does NOT run ``pip install`` or install system binaries
(Tesseract, Ollama, LibreOffice) — those are reported with exact commands. This
keeps the running server from mutating its own environment and stays correct once
the app is packaged.
"""
