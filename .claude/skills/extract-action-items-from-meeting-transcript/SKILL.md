---
name: extract-action-items-from-meeting-transcript
description: Extract the action items from a meeting/call transcript and present them as a clear, readable list, using Linear and Notion workspace context to understand what's being discussed. Trigger with "extract action items", "what tasks came out of this call", "pull the action items from this transcript", "list the follow-ups", or when given a transcript/standup file and asked what needs doing. Read-only — surfaces action items, does not create or modify Linear tickets.
---

# Extract Action Items From Transcript

Read a meeting/call transcript and surface the concrete action items as a clear, well-grounded list. Use the Linear and Notion workspaces **as context** — to resolve who people are, what projects/features/specs are being referenced, and what a vague mention actually points at — so each action item is accurate and understandable on its own.

**This skill is read-only.** It extracts and presents action items. It does **not** create Linear tickets, de-dupe against the backlog, or modify anything in Linear or Notion. (If the user wants candidate tickets created, that's the `process-meeting-transcript` skill.)

## Inputs

The transcript may arrive as a file path, pasted text, or an already-open file. If none is provided or it's ambiguous, ask which transcript to process. Transcripts are often auto-generated (Gemini/Otter/Zoom) and use first-name or nickname references and garbled product/term names — keep names verbatim in the output unless workspace context clearly resolves them (see step 3).

## Workflow

### 1. Extract candidate action items
Read the full transcript. Pull out concrete, actionable items — work to be done, bugs to fix, specs to write, decisions to follow up on, things someone committed to. For each, capture:
- A short imperative title.
- A 1–3 sentence description with the *why* and any specifics mentioned (file names, services, constraints, numbers, deadlines).
- The owner/assignee as named in the transcript (keep the raw name/nickname).
- Any context the speaker gave about urgency, dependencies, or follow-up ("blocked on X", "needs to ship before the demo").

Ignore pure discussion, status updates with no follow-up, and pleasantries. Capture an item once — if the same task is mentioned several times, merge the details rather than listing it twice.

### 2. Understand the context (Linear + Notion)
The point of touching Linear and Notion here is **comprehension, not bookkeeping** — ground the transcript's shorthand so the action items are precise. Use them when a mention is vague, an acronym/product/project name is unclear, or an item references prior work:
- `mcp__linear-server__list_teams` / `mcp__linear-server__list_projects` to recognise project and team names dropped in the conversation.
- `mcp__linear-server__list_issues` (with a `query`) when the transcript alludes to existing work, so the description can reference it accurately ("the follow-up to the auth refactor").
- `mcp__notion__notion-search` for design docs, specs, or RFCs the transcript names; `mcp__notion__notion-fetch` the best hit when it materially sharpens an item's description.
- `mcp__linear-server__list_users` when a nickname is ambiguous and you want to attribute an item correctly.

Keep this lightweight: query only what clarifies an item, batch candidate terms per search, reuse results across items, and don't read whole docs when an excerpt settles the question. This is context-gathering — you are not matching every item against the backlog.

### 3. Resolve names and references
Use what you found to make each item self-explanatory:
- Map transcript nicknames to real people **only when context makes it unambiguous**; otherwise keep the raw name and note the uncertainty. Don't guess.
- Fix garbled product/project/term names when workspace context clearly identifies them (e.g. "as tech" → Aztec, "pixie" → PXE), but keep the speaker's meaning intact.
- Where an item connects to a known Linear project or Notion doc, mention it inline as context so the reader knows where it fits.

### 4. Present the action items
Output a clean, scannable list (grouped by owner, or by theme/project when that reads better). For each action item include:
- **Title** — short and imperative.
- **Owner** — resolved name, or raw nickname if unresolved.
- **Description** — the why + specifics, with any Linear/Notion context woven in or linked.
- **Notes** — deadlines, dependencies, or blockers if mentioned.

If anything was genuinely ambiguous (who owns it, what it refers to), list those briefly at the end as open questions rather than guessing into the list.

## Principles
- **Read-only.** Surface action items; never create or edit Linear tickets or Notion pages.
- **Context for understanding, not de-duping.** Linear and Notion exist here to clarify what's being discussed — not to match items against the backlog or propose tickets.
- **Preserve specifics** from the transcript (numbers, file paths, service names, deadlines) — they're what make an action item actionable.
- **Don't guess on attribution.** Resolve names only when context is clear; otherwise keep the raw name and flag it.
- **One focused question** beats guessing on an ambiguous transcript source or an unresolvable owner.
</content>
</invoke>
