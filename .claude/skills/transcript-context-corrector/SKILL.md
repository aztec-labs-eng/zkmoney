---
name: transcript-context-corrector
description: Make a conservative first-pass correction of likely mistranscriptions in a raw meeting/call transcript — garbled product names, acronyms, technical terms, people names, project names, and typos — using Notion and Linear workspace context to resolve what garbled phrases actually refer to. Trigger with "clean up this transcript", "fix the mistranscriptions", "correct the garbled names in this transcript", or when given a raw auto-generated transcript and asked to fix likely errors. Does NOT summarise, rewrite, or polish.
---

# Transcript Context Corrector

Correct *likely mistranscriptions* in a raw transcript — nothing else. Auto-generated transcripts (Gemini/Otter/Zoom) routinely mangle product names, acronyms, jargon, and names ("CK money" → "zk.money"). This skill fixes those, conservatively, using workspace context to decide what a garbled phrase meant.

**This is correction, not editing.** Never summarise, rephrase for clarity, fix grammar, remove filler, or change speaker intent. The output is the same transcript with mistranscribed tokens repaired and everything else byte-for-byte preserved.

## Inputs

The transcript may arrive as a file path, pasted text, or an already-open file. If none is given or it's ambiguous, ask which transcript to process. If the user supplies a glossary, attendee list, or context note, treat it as the highest-priority evidence source.

## Workflow

### 1. Scan for suspicious phrases
Read the full transcript and flag candidates for correction. Suspicious markers:
- **Non-words / near-words** that resemble a known term phonetically ("CK money", "zee kay money" → zk.money; "ackme prover" → ACVM prover).
- **Malformed product/project/company names** — odd casing, split or merged words, wrong homophone ("get hub" → GitHub, "pixie" → PXE).
- **Acronyms spelled phonetically** ("ess dee kay" → SDK, "jay sigh" → JSI).
- **People names** that look phonetic or inconsistent across the transcript.
- **Technical terms** garbled into common words ("noir" → "nwar"/"north", "barretenberg" mangled).
- **Obvious typos** in otherwise clear words.

Do NOT flag ordinary informal speech, filler, false starts, or grammar — those stay verbatim.

Representative corrections (note the canonical casing/spelling each resolves to):

| Garbled phrase | Intended term |
| --- | --- |
| "old CK money" | "old zk.money" |
| "ZK passport" | "ZKPassport" |
| "obsidian wallet" | "Obsidion Wallet" |
| "as tech network" | "Aztec Network" |
| "no our circuits" | "Noir circuits" |

These show the typical failure modes: phonetic mangling ("CK" → zk, "as tech" → Aztec, "no our" → Noir), wrong-but-close real words ("obsidian" → Obsidion), and spacing/casing drift ("ZK passport" → ZKPassport). Still confirm each against context (step 2) before applying — don't pattern-match blindly.

### 2. Resolve with context, in priority order
For each flagged phrase, find the intended term. Prefer evidence in this order:
1. **User-provided context** — glossary, attendee list, notes the user passed in.
2. **Transcript-local context** — the same or a clearer form appears elsewhere in the transcript; surrounding sentences disambiguate.
3. **Notion** — `mcp__notion__notion-search` for the candidate term and nearby context; `mcp__notion__notion-fetch` the best hit to confirm exact spelling/casing of product, project, or people names.
4. **Linear** — `mcp__linear-server__list_projects`, `mcp__linear-server__list_issues` (with `query`), and `mcp__linear-server__list_users` to confirm project names, feature names, and people.
5. **General knowledge** — only as a last resort, and only for unambiguous, well-known terms (GitHub, TypeScript).

Search efficiently: batch a few candidate terms per query, reuse results across multiple flags, don't re-query the same thing.

### 3. Apply only high-confidence corrections
A correction is applied **only** when evidence makes the intended term clear AND the garbled phrase plausibly maps to it (phonetic/typo proximity). Assign each a confidence:
- **High** — applied. Strong evidence (workspace match + phonetic fit, or a clear transcript-local repeat).
- **Medium / Low** — NOT applied. Listed as an uncertain suggestion instead.

When in doubt, do not apply. A missed correction is cheaper than a wrong one that distorts the record.

### 4. Preserve everything else
- Keep all **timestamps, speaker labels, line breaks, and structure** exactly.
- Replace only the mistranscribed token(s) — leave surrounding words untouched.
- Match the corrected term's canonical casing/spelling from the source (zk.money, PXE, JSI).
- Never merge, reorder, or drop lines. Never change what a speaker meant.

## Output format

Produce three sections:

### 1. Corrected transcript
The full transcript with high-confidence corrections applied in place. Identical to the original except for those tokens.

### 2. Correction log
A table of every applied change:

| Original phrase | Corrected phrase | Confidence | Evidence / reason |
| --- | --- | --- | --- |
| "old CK money" | "old zk.money" | High | Notion product doc names zk.money; phonetic match |

### 3. Uncertain suggestions (not applied)
Medium/low-confidence candidates left untouched, each with the phrase, its location (timestamp/line), the suspected intended term, and why it wasn't confident enough. Let the user confirm any they want applied.

## Principles
- **Conservative by default.** Apply only what the evidence supports; surface the rest, don't guess into the transcript.
- **Correct, don't rewrite.** No summarising, polishing, grammar fixes, or filler removal.
- **Evidence before knowledge.** User context → transcript-local → Notion → Linear → general knowledge, in that order.
- **Preserve the record.** Timestamps, speakers, structure, and intent are inviolable.
- **One focused question** beats guessing on an ambiguous source or an unresolvable name.
