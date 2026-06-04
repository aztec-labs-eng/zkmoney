---
title: Sequence Diagram Rules
---
# Sequence diagram rules (Mermaid on GitHub/Gist)

This repo uses Mermaid `sequenceDiagram` blocks inside Markdown. GitHub/Gist Mermaid rendering is
stricter than many local previewers, so follow these rules to avoid “Unable to render rich display”.

---

## Core rules (do these every time)

- **Use the exact fence + header**:

```mermaid
sequenceDiagram
  participant A
  participant B
  A->>B: message
```

- **One arrow statement per line**: keep `A->>B: ...` on a single line (no wrapping).
- **Prefer simple ASCII in message text**: treat the text after `:` as “unsafe” if it contains
  special tokens.

---

## “Known-bad” tokens in GitHub/Gist (avoid in message text)

These have repeatedly caused parse errors in GitHub/Gist Mermaid:

- **Double pipes**: `||` (example: `r||s`)
- **Semicolons**: `;` inside messages
- **Slash-delimited phrases**: `ok / sender_user_id` (use `ok and sender_user_id`)
- **Overly complex parentheses**: keep parentheses minimal; prefer commas over punctuation
  (`(l2_final now, l1_final later)`).

If you must express something like `r||s`, write it as `r,s` or `r and s`.

---

## Branching (`alt/else/opt`) guidance

GitHub’s Mermaid parser can be fragile with nested branching.

- **Avoid nested `alt`/`else` blocks**.
- **Avoid multiple `alt` blocks inside another `alt`** (common source of “got NEWLINE” errors).
- **Preferred**: use a linear diagram and express conditions with `Note over ...` lines.
- **If you need branching**:
  - keep it shallow (one `alt` with one `else`)
  - keep block contents short
  - ensure every `alt`/`opt` has a matching `end`

---

## Participant naming rules

- **Avoid parentheses in participant aliases**.
  - Bad: `participant RPC1 as Trusted RPC (primary)`
  - Good: `participant RPC1 as Trusted RPC - primary`
- Keep participant labels short; put details into `Note over ...` if needed.

---

## Recommended patterns

### Pattern A: Linear flow with conditional notes (most robust)

```mermaid
sequenceDiagram
  participant App
  participant RPC1 as Trusted RPC - primary
  participant RPC2 as Trusted RPC - fallback

  App->>RPC1: eth_call verify(...)
  Note over App,RPC2: If RPC1 fails, retry via RPC2
  App->>RPC2: eth_call verify(...)
```

### Pattern B: Minimal branching (use only when necessary)

```mermaid
sequenceDiagram
  participant App
  participant DB

  App->>DB: Check receipt_id
  alt New receipt_id
    App->>DB: Credit
  else Duplicate receipt_id
    App->>DB: Ignore
  end
```

---

## Pre-flight checklist (before committing a diagram)

- **Fence** is exactly ```mermaid and starts with `sequenceDiagram`.
- **No `||`**, **no `;`**, no `ok / x` style slashes in message text.
- **No nested branching**; if branching exists, every block has a matching `end`.
- **Participant aliases** contain no parentheses.
- **Lines are not wrapped** by your formatter/editor.

