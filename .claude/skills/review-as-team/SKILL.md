---
name: review-as-team
description: Review current changes against the team's reviewer patterns. start-review runs it too.
argument-hint: "[PR-number | branch-name] [claude-model] [effort]"
---

# Review As Team

One `code-reviewer` agent reviews the diff against every teammate pattern in `<repo_root>/.claude/review/team-rules.md`, and its findings become Local Review threads. `<repo_root>` is `git rev-parse --show-toplevel`, and `$S` is `<repo_root>/.claude/scripts`. Never read the rules file or the diff into this context. The agent reads them.

### 1. Scope and model

- A PR number in the arguments is the scope. Otherwise run `node $S/review-scope.mjs scopes`. If several scopes have content, ask with `AskUserQuestion` (header "Scope"; options Uncommitted / All unpushed / PR #N: <title> / Full branch, limited to scopes with content). If only one has content, use it and say so.
- The model is `opus` and the effort `xhigh`, unless the arguments name a Claude model (`fable`, `opus`, `sonnet`, `haiku`) or an effort (`low`, `medium`, `high`, `xhigh`, `max`). Never ask.
- Run `python3 $S/local-review-post.py ensure-review`. If it fails, report its error and stop.

### 2. Diff

Run `node $S/review-scope.mjs diff <uncommitted | unpushed | branch | PR number>`. It writes the diff to a fresh file and prints its path, `<diff>`. If `node $S/review-scope.mjs passes <diff>` reports `"team": false`, the rules file holds no rules: say so and stop.

### 3. Reviewer

`/start-review` enters here. Make one Agent call with `subagent_type: "code-reviewer"` and the model and effort from step 1. Its prompt is this template, with `<output spec>` replaced by the output spec below:

```text
Review the diff in <diff> the way the user's teammates would, using the review
patterns in <repo_root>/.claude/review/team-rules.md. Read both in full. Each
`## <login>` section holds one reviewer's patterns; apply every section.

The repository is checked out at <repo_root>; paths in the diff are relative
to it. Read the changed files there whenever a pattern depends on the
surrounding code, unless the diff is of a PR that is not checked out here, in
which case work from the diff alone and leave "suggestion" null.

Flag only changed code that matches a documented pattern. Raise nothing the
file does not cover, and leave out matches you are unsure of. An empty result
is fine.

<output spec>
Set "rule" to the bold headline of the pattern matched, and "flagged_by" to
every reviewer whose pattern it matches.
```

**Output spec.** Every review pass uses it, and `review-as-codex/findings-schema.json` mirrors it:

```text
Output only a fenced ```json array. Each finding:
{ "file": <repo-relative path>,
  "line": <first line, numbered in the current file>,
  "end_line": <last line, if more than one>,
  "category": "Security" | "Correctness" | "ApiDesign" | "Architecture"
              | "Clarity" | "Naming" | "Style",
  "rule": <see below>,
  "flagged_by": [<see below>],
  "body": <one or two sentences: what is wrong here and what to change>,
  "suggestion": { "before": <lines copied exactly from the current file, as
                             few as needed, unique in the file>,
                  "after": <replacement lines> } | null,
  "worktree": <in a stack review, the worktree that the finding's `### PR`
               section names; otherwise null> }
Use a suggestion only for a concrete code change. In a stack review, the diff
has one `### PR` section per worktree. Read each section's files in the
worktree it names, and give "file" relative to that worktree.
```

### 4. Post

Merge findings on the same file and line that raise an equivalent issue, with the union of their `flagged_by`. Post them with `printf '%s' "$FINDINGS_JSON" | python3 $S/local-review-post.py post --findings`, which builds each thread's body, suggestion block and passes. Then tell the user: "Posted N findings to Local Review — run **Local Review: Refresh**, go through To do, then `/address-review`."

Never post to GitHub.

---

Adapted from `review-as-team` in github.com/nventuro/dotfiles at f1f1eeb. MIT License, Copyright (c) 2026 Nicolás Venturo.
