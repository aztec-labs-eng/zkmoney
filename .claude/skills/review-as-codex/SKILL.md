---
name: review-as-codex
description: Independent Codex review of current changes in the local checkout.
argument-hint: "[PR-number | branch-name | uncommitted] [codex-model] [effort]"
---

# Review As Codex

Claude gathers the scope and the context, and Codex reviews the real local checkout on its own. Claude's summary is not authoritative, and Codex is never asked to confirm Claude's conclusions. `<repo_root>` is `git rev-parse --show-toplevel`, and `$S` is `<repo_root>/.claude/scripts`.

### 1. Scope and base

- The argument is the scope: `uncommitted`, a PR number, or a branch reviewed against its base. Otherwise run `node $S/review-scope.mjs scopes`. If several scopes have content, ask which one Codex should review. If only one has content, use it and say so.
- `<base>` is `node $S/review-scope.mjs base`. If the branch was cut from something else, such as a release line, ask the user which base to use.

### 2. Context

Collect, briefly:

- the goal of the change, or the issue it solves
- the tests, builds or CI already run, with their results (CI failure URLs or log excerpts, if relevant)
- **assumptions and decisions**, only when this session wrote or changed the code: what was taken for granted without checking, and the design choices made. Write each as a concrete claim about the code that can be checked ("`parse` is only ever called with trimmed input"). If this session did not write the code, leave this out rather than guess.

Don't add your own view of what looks risky, and don't list the changed files: Codex finds the changes itself, and its value is an independent read. Paste the diff only for an external PR that Codex cannot inspect locally.

### 3. Prompt and run

Run `python3 $S/local-review-post.py ensure-review`. If it fails, report its error and stop.

Build `$PROMPT` from the template below, with `<output spec>` replaced by review-as-team's output spec. The first paragraph states the scope: the uncommitted form shown, or for a branch or PR "Review the changes on this branch against `<base>` in the repository at <repo_root>; enumerate them there with `git diff <base>...HEAD`." Leave out the Goal or Already-run line when there is nothing concrete for it, and the assumptions section when step 2 left it out. For an external PR or branch that is not checked out here, add exact fetch instructions or the diff's location.

```text
Review the current UNCOMMITTED changes in the repository at <repo_root>
(staged, unstaged and untracked); enumerate them there with
`git status --porcelain` and `git diff HEAD`.

Goal of the change: ...
Already run: ...

Assumptions and decisions made while writing this change. None of them has
been verified. Treat each as suspect: check it against the code and its
callers, and report it as a finding if it is wrong. Report a decision only if
it causes a bug or clearly worse behavior, not because you would have chosen
differently. These are a starting point, not the scope: review the whole change.
- ...

Report only problems worth fixing before this merges: bugs, unhandled edge
cases, security issues, broken error handling, missing tests for new
behavior, and names that mislead or could be clearer. Skip formatting and
other style. Leave out anything you are unsure of; an empty result is fine.
Do not modify files.

<output spec>
Set "rule" to null and "flagged_by" to [].
```

If the Codex CLI is available and the user wants Claude to run it, run this from `<repo_root>`, with `<findings>` a fresh `mktemp -t codex-findings.XXXXXX` file. Otherwise print the prompt for the user to paste into Codex.

```bash
codex exec --sandbox read-only -m <codex_model> -c 'model_reasoning_effort="<codex_effort>"' \
  --output-schema "<repo_root>/.claude/skills/review-as-codex/findings-schema.json" \
  -o <findings> "$PROMPT" < /dev/null
```

- Use `codex exec`, not `codex review`: review mode ignores the prompt's output format and `--output-schema`. `codex exec` has no scope flags, so the prompt names the changes. With stdin open, Codex waits for more prompt and never starts.
- `<codex_model>` is `gpt-6-astra`, unless the arguments name a Codex model. Resolve a short name such as `sol` to the newest matching slug that `codex debug models` lists with `"visibility": "list"`.
- `<codex_effort>` is `xhigh`, unless the arguments name an effort (`low`, `medium`, `high`, `xhigh`, `max`, `ultra`). Always pass it: a model's default can be no reasoning at all.

### 4. Post

`/start-review` posts Codex's findings itself and skips this step. Discard a finding only if checking the file shows it is clearly invalid. Post the rest with `python3 $S/local-review-post.py post --findings --author codex`, which reads Codex's `{ "findings": [...] }` file or a plain array of the findings kept. Then tell the user: "Posted N Codex findings to Local Review — run **Local Review: Refresh**, go through To do, then `/address-review`."

Never post to GitHub unless the user asks.

---

Adapted from `review-as-codex` in github.com/nventuro/dotfiles at f1f1eeb. MIT License, Copyright (c) 2026 Nicolás Venturo.
