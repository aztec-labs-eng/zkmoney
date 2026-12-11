---
name: start-review
description: Full local review of this branch or its whole PR stack (learnings, team, wallet-guidelines, scope, Claude and Codex passes), posted as Local Review threads. Required before gh pr create; use on /start-review or a request for a full local review.
argument-hint: "[PR-number | branch-name | uncommitted] [claude-model] [codex-model] [effort]"
---

# Start Review

Archive the previous Local Review threads, run up to six passes over one scope, and post every finding as a To do thread. The user triages the threads in VS Code, and `/address-review` acts on them. A change split into several PRs, each in its own worktree, gets one stack review over all of them.

`$S` is `<repo_root>/.claude/scripts`, and `<repo_root>` is `git rev-parse --show-toplevel`. Never read the rule files, the guideline docs or the diff into this context. The reviewer agents read them.

| pass | runs when | checks the diff against |
|---|---|---|
| learnings | `review-scope.mjs passes` says so | `~/.claude/local-review/my-learnings.md` |
| team | `review-scope.mjs passes` says so | `review-as-team`, from its reviewer step |
| guidelines | `review-scope.mjs passes` says so | `internal-docs/conventions/wallet-architecture.md`, plus `internal-docs/proposals/web-wallet-refactor-preamble.md` on refactor work |
| scope | always | the Linear sub-issue, the "Code comments" rules in CLAUDE.md and the write-tests skill |
| claude | always | the general prompt that `review-as-codex` builds |
| codex | always | the same prompt, run by `review-as-codex` |

## 1. Decide everything once

- Sub-issue: the `zkm-<n>` in the branch, or the `ZKM-<n>` in the PR title. Read it with the Linear tools and write its identifier, title and description to a `mktemp` file, `<issue>`. Without a sub-issue, `<issue>` is `none`.
- Stack: when the sub-issue has an umbrella, run `node $S/review-stack.mjs find --umbrella <ID> --title "<title>" --issues <its open sub-issues>`.
- Scope: the argument, otherwise `node $S/review-scope.mjs scopes`.
- Models: the reviewer agents use review-as-team's model and effort, and Codex uses review-as-codex's. An effort named in the arguments applies to every pass. Never ask.
- Run `python3 $S/local-review-post.py ensure-review`, then `pending`.
- Ask one `AskUserQuestion`, with only the questions that apply:
  - Archive anyway, when `pending` lists threads (`filePath:line — note`). A "no" stops here, so the user can finish them with `/address-review`.
  - Stack, when `find` printed several worktrees (`<issue> <branch> (base <base>)`). The options are all of them (recommended) or this worktree only. For this worktree only, run `find` again with `--issues <this sub-issue>`.
  - Scope, when several scopes have content and this is not a stack review.
  - Refactor, when the guidelines pass runs and the branch name, commits and PR title leave it unclear whether this is web wallet refactor work.
- Run `local-review-post.py archive`.
- Write the diff once with `node $S/review-scope.mjs diff <scope>`. It prints the diff's path, `<diff>`. Then `node $S/review-scope.mjs passes <diff>` says which optional passes run.

The sub-skills below must not ask these questions again or rewrite the diff.

### Stack review

- Run each `local-review-post.py` command in every worktree of the stack file, as `(cd <wt> && python3 $S/local-review-post.py <command>)`. Show each pending thread with its worktree.
- Write `<diff>` with `node $S/review-stack.mjs diff <stack file> <diff>`.
- `<issue>` holds every sub-issue. The scope agent checks each `### PR` section against that PR's own sub-issue.
- In each reviewer prompt, replace the paragraph that names `<repo_root>` as the checkout with: "Each `### PR` section of the diff names the worktree its files are checked out in. Paths in that section are relative to it." Codex's scope paragraph is: "Review the stack of PRs in <diff>. Each `### PR` section holds one PR's changes against its base."
- Merge findings only within one worktree, and post each worktree's findings from that worktree. A finding whose `worktree` is null belongs to this worktree.
- The summary sums each pass over the worktrees and adds a line per worktree with its thread count. Write the review record in each worktree.

## 2. Build the general prompt

Follow `review-as-codex` through its context and prompt steps, skipping its scope step, to get `$PROMPT`. Don't run Codex yet.

## 3. Run every pass in one message

- **Codex**: review-as-codex's `codex exec` command in the background, as `SECONDS=0; <command>; echo "codex took ${SECONDS}s"`. If Codex has to run again, add the two times.
- **Team**: `review-as-team` from its reviewer step, with the same `<diff>`. Collect its findings instead of posting them.
- **Claude**: a `code-reviewer` agent whose prompt is exactly `$PROMPT`. It starts without this session's context, which makes it a second opinion.
- **Learnings, guidelines, scope**: one `code-reviewer` agent each, with the template below, `<output spec>` replaced by review-as-team's output spec.

Learnings:

```text
Review the diff in <diff> against the user's own coding rules in
~/.claude/local-review/my-learnings.md. Read both in full.

The repository is checked out at <repo_root>; paths in the diff are relative
to it. Read the changed files there whenever a rule depends on the
surrounding code, unless the diff is of a PR that is not checked out here, in
which case work from the diff alone and leave "suggestion" null.

Flag only changed code that breaks a rule written in that file. Raise nothing
the file does not cover, and leave out matches you are unsure of. An empty
result is fine.

<output spec>
Set "rule" to the bold headline of the rule broken, and "flagged_by" to
["learnings"].
```

Guidelines, with `<docs>` the guidelines and, on refactor work, the preamble:

```text
Review the diff in <diff> against the wallet rules in <docs>. Read them all in
full. The guidelines win over the preamble where they differ.

The repository is checked out at <repo_root>; paths in the diff are relative
to it. Read the changed files there whenever a rule depends on the
surrounding code, unless the diff is of a PR that is not checked out here, in
which case work from the diff alone and leave "suggestion" null.

Flag only changed code that breaks a rule written in those documents. Raise
nothing they do not cover, and leave out matches you are unsure of. An empty
result is fine. Never edit any file.

<output spec>
Set "rule" to the heading of the section whose rule is broken, and
"flagged_by" to ["guidelines"].
```

Scope:

```text
Review the diff in <diff> for three kinds of problem, and nothing else:

1. Scope creep: a change that the Linear sub-issue in <issue> does not ask
   for. Skip this check when <issue> is "none".
2. Comments that break the "Code comments" rules in <repo_root>/CLAUDE.md,
   such as a comment that restates the code or narrates the change.
3. Tests that break <repo_root>/.claude/skills/write-tests/SKILL.md, or that
   only restate the implementation, check a constant, or duplicate another
   test's case. Near-identical cases that one table could hold count too.

Read <issue> and both rule files in full. The repository is checked out at
<repo_root>; paths in the diff are relative to it. Read the changed files
there when a finding depends on the surrounding code.

Leave out matches you are unsure of. An empty result is fine. Never edit any
file.

<output spec>
Set "rule" to "scope creep", "comments" or "tests", and "flagged_by" to
["scope"].
```

## 4. Post the rule passes

Merge the learnings, team, guidelines and scope findings: findings on the same file and line that raise an equivalent issue become one, with the union of their `flagged_by`. Post them with `python3 $S/local-review-post.py post --findings`, which sets each thread's author, body and passes from `flagged_by`. Keep the `ids` it prints.

Hold the claude and Codex findings until both are in and this step has posted.

## 5. Post the general reviews

- A finding that both claude and Codex raised (same file, overlapping lines, same issue) is one finding with `"author": "claude"`, `"label": "claude, codex agree"` and `"passes": ["claude", "codex"]`. It takes the higher-priority category (Security/Correctness > ApiDesign > Architecture > Clarity > Naming > Style) and the more concrete suggestion. Both agreeing is the strongest signal of the run.
- A finding equivalent to a thread from step 4 is not posted again. Record its reviewer on that thread: `printf '%s' '[{"id": "<thread id>", "passes": ["claude"]}]' | python3 $S/local-review-post.py add-passes`.
- Discard a finding only if checking the file shows it is clearly invalid. Post the rest with `post --findings --author claude` and `post --findings --author codex`.

## 6. Summary

Report the counts from `python3 $S/local-review-post.py stats` in this format:

```text
Archived 12 threads → <archive_file>

  pass        found   unique     time
  learnings       9   6 (67%)    1m 52s
  team           11   6 (55%)    3m 05s
  guidelines      4   3 (75%)    2m 10s
  scope           2   2 (100%)   1m 30s
  claude          7   5 (71%)    2m 41s
  codex           1   1 (100%)   7m 18s

23 To do threads after dedup
```

- The archive line comes from `archive`'s output. Leave it out when nothing was archived.
- A pass missing from `stats` shows `0` and `—`, and a pass that did not run shows `skipped`. The total is `stats`' `threads`.
- `time` is the `duration_ms` of each pass's agent (for the team pass, its reviewer agent), and for Codex the time its command printed.
- If `~/.claude/scripts/inject-learnings.py` exists, end with the warning `python3 ~/.claude/scripts/inject-learnings.py check` prints, if any.

Record the reviewed head, which `gh pr create` requires: `echo "$(git rev-parse HEAD) $(git branch --show-current)" > "$(git rev-parse --git-path local-review-head)"`.

Then tell the user to run **Local Review: Refresh**, **Step through** the To do threads, and then `/address-review`. If the panel shows another review, they run **Local Review: Choose What to Review…** and pick the umbrella's **All PRs** row or this worktree's row. A pass with no findings is a fine outcome: never force findings. Never post to GitHub.

---

Adapted from `start-review` in github.com/nventuro/dotfiles at f1f1eeb. MIT License, Copyright (c) 2026 Nicolás Venturo.
