---
name: start-review
description: Start a fresh local review of current changes, or of every worktree of a change split into several PRs — archive the previous review's threads, then run the full battery (self-review against your own learnings, teammate-pattern review via review-as-team, a wallet-guidelines check, a privacy check, and independent general reviews by Claude and Codex), posting every finding as a To do thread in the Local Review extension for you to decide on and /address-review to act on. Use before opening a PR, when the user says "/start-review", or when the user asks for a full/complete local review before shipping.
argument-hint: "[PR-number | branch-name | uncommitted] [claude-model] [codex-model] [effort]"
---

# Start Review

Starts a fresh review: the previous review's threads are archived, then up to
seven independent passes run over one scope. All findings are posted as To do threads
in the Local Review extension (author names below); the user decides in VS Code
what happens to each, and `/address-review` carries it out:

1. **learnings** — the diff checked against your own standing feedback
   (`~/.claude/local-review/my-learnings.md`, the full file — not the
   SessionStart digest). Skipped when that file is missing or empty.
2. **team** — teammate review patterns (the `review-as-team` skill), from
   `<repo_root>/.claude/review/team-rules.md`. Skipped when that file holds no
   rules outside code blocks (`awk '/^```/{f=!f; next} !f && /^- \*\*/' <file> | wc -l` prints `0`).
3. **guidelines** — the diff checked against
   `<repo_root>/internal-docs/conventions/wallet-architecture.md`, and on a refactor
   branch also `<repo_root>/internal-docs/proposals/web-wallet-refactor-preamble.md`.
   Runs only when the diff touches `packages/web-wallet`, `wallet-features`,
   `front-core` or `passkey-web`:
   `grep -qE '^diff --git a/.* b/packages/(web-wallet|wallet-features|front-core|passkey-web)/' <diff>`.
4. **scope** — the diff checked against the Linear sub-issue the branch names,
   the comment rules in `<repo_root>/CLAUDE.md` and the test rules. It flags
   changes the sub-issue does not ask for (**scope creep**), comments that break
   the rules, and tests that only restate the code. Always runs. Without a
   sub-issue it skips the scope-creep check.
5. **privacy** — every value the diff makes public, or sends to a server, checked
   against `<repo_root>/internal-docs/conventions/privacy.md`. Always runs.
6. **claude** — a general review by a fresh Claude agent, given the same prompt
   as Codex.
7. **codex** — independent external review (the `review-as-codex` skill).

A change that spans several PRs, each in its own worktree, gets one **stack
review** over all of them (below).

`<repo_root>` is `git rev-parse --show-toplevel`. Do NOT read the learnings
files, the team rules, the guideline docs or diff content into main context;
the reviewer agents read them themselves. Never edit the two guideline docs.

## 1. Decide everything once

- Find the sub-issue: the `zkm-<n>` in the branch name, or the `ZKM-<n>` in the
  PR title. Read it with the Linear tools, and write its identifier, title and
  description to a fresh file (`mktemp -t review-issue.XXXXXX`). That path is
  `<issue>` below. Without a sub-issue, `<issue>` is `none`.
- Find the stack: when the sub-issue has a parent umbrella, list the
  umbrella's open sub-issues (not Done or Canceled) and run
  `node "<repo_root>/.claude/scripts/review-stack.mjs" find --umbrella <ID> --title "<umbrella title>" --issues <open sub-issue IDs, comma-separated>`.
  It writes the stack file and prints its path and its worktrees: each local
  worktree whose branch names one of the sub-issues, bottom PR first, with the
  base its PR diffs against. With more than one worktree, the review is a
  stack review unless the user picks this worktree only.
- Scope: the argument wins; otherwise detect as review-as-team step 2 does
  (uncommitted / all unpushed / PR / full branch).
- Models and effort, never asked: the learnings, team, guidelines, scope, privacy and claude
  reviewer agents use the model and effort review-as-team step 2 resolves from the
  arguments, and Codex the ones review-as-codex step 4 resolves. An effort level
  named in the arguments applies to all passes.
- Ensure threads have somewhere to land:
  `python3 "$(git rev-parse --show-toplevel)/.claude/scripts/local-review-post.py" ensure-review`
- Check what the previous review left unfinished:
  `python3 "$(git rev-parse --show-toplevel)/.claude/scripts/local-review-post.py" pending`. Each entry is a thread
  handed to Claude that `/address-review` hasn't handled, or one of the user's
  own comments that isn't closed.
- One `AskUserQuestion` combining every question the passes would ask:
  - Archive anyway (only if `pending` is non-empty): list the pending threads as
    `filePath:line — note`. Archiving keeps them in the archive but out of the
    new review; a "no" stops here, so the user can finish them first with
    `/address-review`.
  - Stack (only if `find` printed more than one worktree): list each as
    `<issue> <branch> (base <base>)`. The options are all of them
    (recommended) and this worktree only. On this worktree only, run `find`
    again with `--issues <this sub-issue>`. The stack file then names only
    this worktree, so the panel and `/address-review` stay in it.
  - Scope (only if several scopes have content, and not in a stack review).
  - Refactor (only if the guidelines pass runs and the branch name, commit
    subjects and PR title leave it unclear): is this branch part of the web
    wallet refactor?
- Archive the previous review. This moves every thread to the review's
  `archive/` directory and clears its Reviewed marks:
  `python3 "$(git rev-parse --show-toplevel)/.claude/scripts/local-review-post.py" archive`
- Write the diff once, to a fresh file created as in review-as-team step 3, using
  its commands for the chosen scope. That path is `<diff>` below. Decide which
  passes run from the rules in the list above.

The sub-skills invoked below must not re-ask any of these or rewrite the diff —
enter them at the step noted.

### Stack review

A stack review runs each pass once over every PR in the stack file, and posts
each finding in the worktree of the PR that changes its line. Every step works
as written, with these changes:

- Run each `local-review-post.py` command (`ensure-review`, `pending`,
  `archive`, `post`, `add-passes`, `stats`) once per worktree `<wt>` in the
  stack file: `(cd <wt> && python3 "<repo_root>/.claude/scripts/local-review-post.py" <command>)`.
  Show each pending thread with its worktree.
- Each PR's diff is its branch against its base, uncommitted changes included.
  Write all of them to `<diff>` with
  `node "<repo_root>/.claude/scripts/review-stack.mjs" diff <stack file> <diff>`.
  Each PR's section starts with a `### PR` header that names its sub-issue,
  branch, worktree and base.
- `<issue>` holds every sub-issue in the stack, and the scope agent checks
  each PR's section against that PR's own sub-issue.
- In each reviewer prompt, replace the paragraph that names `<repo_root>` as
  the checkout with: "Each `### PR` section of the diff names the worktree its
  files are checked out in. Paths in that section are relative to it." Codex's
  scope paragraph is: "Review the stack of PRs in <diff>. Each `### PR`
  section holds one PR's changes against its base."
- Merge findings only within one worktree. Post each worktree's findings from
  that worktree. A finding whose `worktree` is null goes to this worktree.
- The summary sums each pass's counts over the worktrees, and adds one line
  per worktree with its thread count. Write the review record in each
  worktree.

## 2. Build the general review prompt

Invoke `review-as-codex` with the chosen scope. Follow it through context
gathering and prompt building (skip its scope detection) to get `$PROMPT`, but
don't run `codex exec` yet: step 3 launches it with the other passes.

## 3. All passes in parallel

Send every pass that runs in a single message:

**Codex** — review-as-codex's `codex exec` command (step-1 Codex model and
effort), with `run_in_background`. Prefix the command with `SECONDS=0; ` and end
it with `; echo "codex took ${SECONDS}s"`, so it reports how long the pass ran
(step 6); if Codex has to be rerun, add the two times.

**Learnings agent** — one Agent call (`code-reviewer`, step-1 model and effort). Its prompt
is this template, with `<diff>`, `<repo_root>` (`git rev-parse --show-toplevel`)
and review-as-team's step-4 output spec filled in:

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

**Guidelines agent** — one Agent call (`code-reviewer`, step-1 model and
effort). Its prompt is this template, with `<diff>`, `<repo_root>`, `<docs>`
(the architecture guidelines, plus the refactor preamble on a refactor branch)
and review-as-team's step-4 output spec filled in:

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

**Scope agent** — one Agent call (`code-reviewer`, step-1 model and effort).
Its prompt is this template, with `<diff>`, `<repo_root>`, `<issue>` and
review-as-team's step-4 output spec filled in:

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

**Privacy agent** — one Agent call (`code-reviewer`, step-1 model and effort).
Its prompt is this template, with `<diff>`, `<repo_root>` and review-as-team's
step-4 output spec filled in:

```text
zk.money is a privacy wallet. Review the diff in <diff> for one thing: what it
tells the world, or a server, about a user. Read
<repo_root>/internal-docs/conventions/privacy.md in full.

The repository is checked out at <repo_root>; paths in the diff are relative
to it.

First list every value the diff puts in a transaction, its calldata, an event, contract storage, a contract address or a request to a server. Include
a value the diff only passes along, and one that has no effect, such as the
recipient of a zero tip. Then trace each one in the code, both ways: back to
where it comes from, and on to where it is published. A field's name proves
nothing: a "refund" or "tip" address can be the user's own account. For each
one, answer the four questions under "Reviewing a change".

Report each value that no invariant allows, each address added to a channel's
"publishes" without a reason, and each test that asserts a leak as correct.
Name the value, where it becomes public, and what an observer learns from it.
Report a leak even when a comment or the PR says that it is intended. Leave
out a value that was public in the same place before the diff. An empty result
is fine. Never edit any file.

<output spec>
Set "category" to "Security", "rule" to the ID of the invariant broken, and
"flagged_by" to ["privacy"]. Above the JSON, list the values you checked, one
per line, each with where it becomes public and the ID that allows it.
```

**Team pass** — invoke `review-as-team` entering at its step 4 (reviewer agent,
step-1 model and effort, the same `<diff>`), and collect its findings instead of
letting it post.

**Claude agent** — one Agent call (`code-reviewer`, step-1 model and effort) whose prompt
is exactly the `$PROMPT` from step 2, so both general reviewers
get the same scope, context and assumptions to distrust, and return the same
JSON. It starts with none of this session's context, which is what makes it a
second opinion rather than a re-read of Claude's own work.

## 4. Merge and post

Merge the learnings, team, guidelines, scope and privacy results per review-as-team
step 5 (same file/line + equivalent issue → one finding, union `flagged_by`),
then post them per its step 6. Author is `learnings`, `guidelines`, `scope` or
`privacy` when only that pass flagged it, with a body starting
`"[<category>] (<author>: <rule>)\n\n<body>"`; `team` otherwise. Give each
finding `"passes"`: `"learnings"` when its `flagged_by` includes `learnings`,
`"guidelines"` when it includes `guidelines`, `"scope"` when it includes
`scope`, `"privacy"` when it includes `privacy`, and `"team"` when it includes
anyone else.
Keep the `ids` that `post` prints (each finding's thread, in input order) for
step 5.

Hold the claude and Codex findings until both are in and this step has posted
(step 5 checks them against these threads).

## 5. Merge the general reviews

Once the claude agent and Codex have both finished, take Codex's findings from
review-as-codex step 5 and merge them with the claude agent's. Claude and Codex review
independently, so a finding both raised is the strongest signal of the run:

- A finding both raised (same file, overlapping lines, same issue) becomes one
  thread, authored `claude`, with a body starting
  `"[<category>] (claude, codex agree)\n\n<body>"` (the higher-priority of the
  two categories, per Guidelines), the more concrete of the two suggestions,
  and `"passes": ["claude", "codex"]`.
- Every other finding keeps its own reviewer as author, with a body starting
  `"[<category>] (<reviewer>)\n\n<body>"`.

A finding equivalent to one posted in step 4 is not posted again; instead,
record that its reviewers raised that thread too:
`printf '%s' '[{"id": "<thread id>", "passes": ["claude"]}]' | python3 "$(git rev-parse --show-toplevel)/.claude/scripts/local-review-post.py" add-passes`.
Post the rest the way review-as-codex step 5 posts Codex's.

## 6. Summary

Get the per-pass counts with
`python3 "$(git rev-parse --show-toplevel)/.claude/scripts/local-review-post.py" stats` and report in this format:

```text
Archived 12 threads → <archive_file>

  pass        found   unique     time
  learnings       9   6 (67%)    1m 52s
  team           11   6 (55%)    3m 05s
  guidelines      4   3 (75%)    2m 10s
  scope           2   2 (100%)   1m 30s
  privacy         1   1 (100%)   2m 20s
  claude          7   5 (71%)    2m 41s
  codex           1   1 (100%)   7m 18s

24 To do threads after dedup

Public values checked: Across depositor = refund escrow (PI-1); release tip recipient = fee jar (PI-1)
```

- The archive line comes from step 1's `archive` output; leave it out when
  nothing was archived.
- `found` and `unique` are each pass's counts from `stats`, with `unique` also
  as a percentage of `found`. A pass missing from `stats` found nothing: show
  `0` and `—`. A pass that did not run shows `skipped` in place of its counts.
  The thread total is `stats`' `threads`.
- The last line lists the values the privacy pass checked, or `none`.
- `time` is how long each pass ran: the `duration_ms` in its agent's completion
  notification (for the team pass, its reviewer agent's), and for Codex the time
  its command printed.
- If `~/.claude/scripts/inject-learnings.py` exists, end the summary with the
  warning `python3 ~/.claude/scripts/inject-learnings.py check` prints when
  `my-learnings.md` is over the cap, if it prints one.

Record the reviewed commit and branch. The hook on `gh pr create` refuses a PR without this record:
`echo "$(git rev-parse HEAD) $(git branch --show-current)" > "$(git rev-parse --git-path local-review-head)"`.

Then remind: run **Local Review: Refresh**, go through To do (**Step through** in
the Comments view), then `/address-review`. If the panel shows another
review, run **Local Review: Choose What to Review…** and pick the umbrella's
**All PRs** row, or this worktree's row under it. A pass returning zero findings is a
fine outcome — report it, don't force findings.

## Guidelines

- Never post to GitHub.
- Priority order when sorting merged findings: Security/Correctness > ApiDesign
  > Architecture > Clarity > Naming > Style.

---

Adapted from `start-review` in github.com/nventuro/dotfiles at f1f1eeb. MIT License, Copyright (c) 2026 Nicolás Venturo.
