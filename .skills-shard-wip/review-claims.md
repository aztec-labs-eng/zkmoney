# Review skills: claim inventory

At a71e2ce283. Classes: restates, enforceable, judgment. Evidence that begins `ENFORCED:` names the existing check that covers an enforceable claim. Paths without a directory are under `.claude/scripts/`, and `src/` is `packages/tooling/local-review-vscode/src/`.

## .claude/skills/start-review/SKILL.md

15959 bytes. 51 claims: 13 restates, 17 enforceable (2 already enforced), 21 judgment. Verdict: trim. Orchestrator. Prompts, pass definitions and merge calls are the judgment core. Restated script behavior (ensure-review/pending/archive/find/diff/add-passes/ids) and the scope, diff, pass-selection and body-format procedures go to review-scope.mjs and post --findings. Stale: the priority sort is dead because the extension orders threads by file then line. The draft is 10.4 KB (from 16.0 KB); the three prompt templates take most of it.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Archives the previous review, runs up to six passes over one scope, posts findings as To do threads; /address-review carries out the user's decisions | restates | local-review-post.py:16-21 (archive, post), :405 (stage "todo") | delete, code says it (one-line intro) |
| 2 | learnings pass reads the full ~/.claude/local-review/my-learnings.md; skipped when missing or empty | enforceable | not enforced; user dotfile outside the repo | script: `review-scope.mjs passes <diff>` → `learnings` (drafted) |
| 3 | team pass reads .claude/review/team-rules.md; skipped when no `- **` line outside code blocks (awk one-liner) | enforceable | not enforced in code; .claude/review/team-rules.md:16 states the same rule | script: `review-scope.mjs passes <diff>` → `team` (drafted) |
| 4 | guidelines pass runs only when the diff touches packages/web-wallet, wallet-features, front-core or passkey-web (grep) | enforceable | not enforced; CLAUDE.md:15 names the same four packages | script: `review-scope.mjs passes <diff>` → `guidelines` (drafted) |
| 5 | guidelines docs are wallet-architecture.md, plus the refactor preamble on refactor work; guidelines win over the preamble | restates | CLAUDE.md:15 (wallet code follows wallet-architecture.md; a refactor task also follows the preamble); both files exist | delete, code says it (keep the two paths in the pass table) |
| 6 | Whether the branch is web wallet refactor work; ask when branch name, commits and PR title leave it unclear | judgment | no signal in code | keep |
| 7 | scope pass: diff vs the Linear sub-issue (scope creep), CLAUDE.md "Code comments" and write-tests rules; always runs; no sub-issue skips scope creep | judgment | CLAUDE.md:100 and .claude/skills/write-tests/SKILL.md exist | keep (prompt template) |
| 8 | A change spanning several PRs in worktrees gets one stack review | judgment | review-stack.mjs:3-5 | keep, one line |
| 9 | `<repo_root>` is `git rev-parse --show-toplevel` | restates | git | delete, code says it |
| 10 | Don't read learnings, team rules, guideline docs or the diff into main context; reviewer agents read them | judgment | context hygiene | keep |
| 11 | Never edit the two guideline docs | enforceable | ENFORCED: .claude/agents/code-reviewer.md:6 gives the reviewer agents Read/Grep/Glob/Bash only, and the guidelines prompt says "Never edit any file" (partial: Bash can still write) | delete |
| 12 | Sub-issue = `zkm-<n>` in the branch or `ZKM-<n>` in the PR title; read it with Linear tools into a mktemp file; else `none` | enforceable | not enforced; branch parsing exists as review-stack.mjs:28-32 `issueOf` with no CLI; the Linear read needs the agent | script: `review-stack.mjs issue` printing the ZKM id (not drafted); keep the Linear read |
| 13 | Stack: list the umbrella's open sub-issues, run `review-stack.mjs find --umbrella --title --issues`; it writes the stack file and prints worktrees bottom first with their bases | restates | review-stack.mjs:7-8, 86-125, usage :167 | delete, code says it (keep the command) |
| 14 | Scope: the argument wins, else detect uncommitted / unpushed / PR / full branch as review-as-team does | enforceable | not enforced | script: `review-scope.mjs scopes` (drafted) |
| 15 | Models and effort are never asked; reviewer agents use review-as-team's defaults, Codex review-as-codex's; an effort named applies to all passes | enforceable | not enforced: .claude/agents/code-reviewer.md has no `model:` | pin `model: opus` in code-reviewer.md frontmatter; Codex defaults in a wrapper; keep "named effort applies to all" |
| 16 | `ensure-review` gives threads somewhere to land | restates | local-review-post.py:11-13, 240-258 | delete, code says it (keep the command) |
| 17 | `pending` lists threads with Claude and the user's own threads that are not closed | restates | local-review-post.py:14-15, 281-297 | delete, code says it |
| 18 | One AskUserQuestion for every question: archive anyway (if pending), stack all vs this worktree, scope (if several), refactor (if unclear); "no" to archive stops | judgment | UX | keep (trim) |
| 19 | "This worktree only" reruns find with `--issues <this>`, so the stack file, panel and /address-review name only this worktree | restates | review-stack.mjs:86-125 builds the file from --issues; local-review-vscode/src/stack.ts:15; README:21-33 | delete, code says it (keep the rerun instruction) |
| 20 | `archive` moves every thread to archive/ and clears Reviewed marks | restates | local-review-post.py:16-17, 310-345 | delete, code says it |
| 21 | Write the diff once to a fresh file with review-as-team step 3's commands | enforceable | not enforced | script: `review-scope.mjs diff <scope>` (drafted) |
| 22 | Sub-skills must not re-ask these questions or rewrite the diff; enter them at the noted step | judgment | orchestration | keep |
| 23 | Stack review: run every local-review-post.py command once per worktree via `(cd <wt> && …)`, showing pending threads with their worktree | enforceable | not enforced: the script works on the cwd only (local-review-post.py:30) | script: `local-review-post.py --stack <file> <cmd>` (not drafted) |
| 24 | Stack diff: `review-stack.mjs diff <stack> <diff>`, each PR against its base incl. uncommitted, under a `### PR` header naming sub-issue, branch, worktree, base | restates | review-stack.mjs:9-10, 128-155 | delete, code says it (keep the command) |
| 25 | `<issue>` holds every sub-issue; the scope agent checks each PR's section against its own sub-issue | judgment | — | keep |
| 26 | Stack prompts: swap the checkout paragraph for the worktree paragraph; Codex's scope paragraph names the stack diff | judgment | prompt text | keep |
| 27 | Merge findings only within one worktree; post each worktree's findings from it; null `worktree` goes to this worktree | enforceable | not enforced: `post` has no worktree routing (local-review-post.py:348-422) | script: `local-review-post.py --stack` routing by `worktree` (not drafted) |
| 28 | Stack summary sums each pass over the worktrees, adds per-worktree thread counts; write the review record in each worktree | enforceable | not enforced | script: `stats` over a stack file (not drafted) |
| 29 | Build `$PROMPT` through review-as-codex's context and prompt steps, skipping its scope detection; don't run codex yet | judgment | orchestration | keep |
| 30 | Launch every pass in a single message | judgment | orchestration | keep |
| 31 | Codex runs in the background wrapped in `SECONDS=0; …; echo "codex took ${SECONDS}s"`; add the times on a rerun | enforceable | not enforced | script: a codex wrapper that prints its duration (not drafted) |
| 32 | Learnings agent prompt template | judgment | prompt | keep (could move to .claude/agents/) |
| 33 | Guidelines agent prompt template | judgment | prompt | keep |
| 34 | Scope agent prompt template | judgment | prompt | keep |
| 35 | Team pass: enter review-as-team at its reviewer step and collect findings instead of posting | judgment | orchestration | keep |
| 36 | Claude agent's prompt is exactly `$PROMPT`, the same as Codex's; a fresh context makes it a second opinion | judgment | — | keep |
| 37 | Merge rule-pass findings: same file/line and equivalent issue → one finding, union `flagged_by` | judgment | post only dedups same author + [tag] + code (local-review-post.py:152-161, 364-399), not across passes | keep |
| 38 | Author is learnings/guidelines/scope when only that pass flagged it, else team; body `[<category>] (<author>: <rule>)`; `passes` mapped from `flagged_by` | enforceable | not enforced | script: `local-review-post.py post --findings` builds author, body and passes (drafted) |
| 39 | Keep the `ids` that `post` prints, in input order | restates | local-review-post.py:21, 376-421 | delete, code says it |
| 40 | Hold the claude and Codex findings until both are in and step 4 has posted | judgment | orchestration | keep |
| 41 | A finding both claude and Codex raised becomes one claude thread "(claude, codex agree)", higher-priority category, more concrete suggestion, passes [claude, codex] | judgment | equivalence and "more concrete" are judgment | keep the merge rule; body via `post --findings` with `label` |
| 42 | Other general findings keep their reviewer as author, body `[<category>] (<reviewer>)` | enforceable | not enforced | `post --findings --author <reviewer>` (drafted) |
| 43 | A general finding equivalent to a step-4 thread is not reposted; `add-passes` records its reviewers on that thread | restates | local-review-post.py:22-23, 425-454 | delete, code says it (keep the command) |
| 44 | Summary table: stats found/unique (as %), missing pass `0`/`—`, not run `skipped`, total = threads, archive line from archive output | enforceable | not enforced: stats prints JSON only (local-review-post.py:576-614) | script: `stats --table` taking pass times (not drafted) |
| 45 | Pass time = each agent's completion `duration_ms`, Codex's printed time | judgment | harness-only data | keep, one line |
| 46 | End with `~/.claude/scripts/inject-learnings.py check`'s over-cap warning when that script exists | enforceable | not enforced; user dotfile outside the repo | fold into a summary script, or drop (personal dotfile) |
| 47 | Record `<HEAD> <branch>` at `git rev-parse --git-path local-review-head`; the gh pr create hook refuses a PR without it | enforceable | ENFORCED: .github/scripts/pr-create-check.mjs:90-106, 126-127 (deny :151-166) via .claude/hooks/pr-create-check.mjs, PreToolUse in .claude/settings.json | keep the command; drop the explanation |
| 48 | Remind: Local Review: Refresh, Step through To do, /address-review; another review shown → Choose What to Review… → All PRs row | restates | local-review-vscode/package.json commands localPrReview.refresh, stepThrough, reviewStack; README:21-33 | trim to one line |
| 49 | Zero findings from a pass is fine; don't force findings | judgment | — | keep |
| 50 | Never post to GitHub | judgment | no hook can tell a review run from other gh use | keep |
| 51 | Priority order Security/Correctness > ApiDesign > Architecture > Clarity > Naming > Style when sorting merged findings | restates | stale/dead: the extension orders threads by file then line (local-review-vscode/src/views/localCommentsProvider.ts:76-77, src/stack.ts:88-99); only the agree-merge's category pick uses the order | delete the sort; keep the order for the agree category |

## .claude/skills/start-review/SKILL.md#description

592 bytes. 6 claims: 4 restates, 1 enforceable (1 already enforced), 1 judgment. Verdict: trim. In every agent's context. Stale: lists five passes and omits scope. Proposed (245 B): "Full local review of this branch or its whole PR stack (learnings, team, wallet-guidelines, scope, Claude and Codex passes), posted as Local Review threads. Required before gh pr create; use on /start-review or a request for a full local review."

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Fresh local review of current changes, or of every worktree of a change split into several PRs | restates | SKILL.md body; review-stack.mjs:3-5 | trim to "this branch or its whole PR stack" |
| 2 | Archives the previous review's threads | restates | local-review-post.py:16-17 | delete |
| 3 | Runs learnings, team (review-as-team), wallet-guidelines, Claude and Codex passes | restates | stale: omits the scope pass (SKILL.md:26-30) | list all six |
| 4 | Posts findings as To do threads in Local Review for /address-review | restates | local-review-post.py:18-21 | keep short |
| 5 | Use before opening a PR | enforceable | ENFORCED: pr-create-check.mjs:126-127 denies `gh pr create` without a start-review record | keep as "required before gh pr create" |
| 6 | Triggers: "/start-review", a full or complete local review before shipping | judgment | — | keep |

## .claude/skills/address-review/SKILL.md

12751 bytes. 40 claims: 18 restates, 7 enforceable (0 already enforced), 15 judgment. Verdict: trim. The judgment core is per-thread decisions, reply quality, close:false/anchor and the learn step. The storage layout, field table, stage meanings and script semantics restate local-review-post.py and the extension. Stale: the 'Base vs Compare' picker no longer exists, and the passes list omits scope. The draft is 5.4 KB (from 12.8 KB).

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Acts on threads in the Local Review extension (`nventuro.local-pr-review`), stored as JSON under .vscode/local-reviews/ | restates | local-review-vscode/package.json (name local-pr-review, publisher nventuro); local-review-post.py:164-176 | delete, code says it |
| 2 | Stages: To do (user's move), With Claude (reply, own comment, Apply, Apply & close), Later (back to To do), Closed (never read) | restates | local-review-vscode/src/types.ts:52-60; package.json command titles; README:37-43 | trim to "act on With Claude threads" |
| 3 | Runs without asking for approval; decides per thread | judgment | — | keep |
| 4 | `list-actionable` selects, `apply-results` writes in one call | restates | local-review-post.py:24-27 | delete, code says it |
| 5 | User checks the outcome with Local Review: Refresh; every handled thread is closed or back in To do | restates | package.json localPrReview.refresh; local-review-post.py:547-558 | delete |
| 6 | Threads are the only place the user reads answers; the chat gets only the status report and learnings lines | judgment | — | keep |
| 7 | registry.json shape `{version, reviews, activeReviewId}` and review fields | restates | local-review-post.py:164-176, 195-231; src/types.ts LocalPr | delete, code says it |
| 8 | `<source>_<target>/comments.json`, `/` → `-`, and its shape | restates | local-review-post.py:99-101, 261-278 | delete, code says it |
| 9 | Thread field table: id, filePath, 0-based start/endLine, stage, request, applied, passes, comments | restates | src/types.ts:60-92; local-review-post.py:30-33; stale: the passes list omits `scope` | delete, code says it |
| 10 | Find the newest stack file naming this worktree (`ls -t … \| grep -lF`) | enforceable | not enforced; no script prints it | script: `review-stack.mjs current` (not drafted) |
| 11 | With a stack file, run steps 1–3 per worktree, bottom first, via `(cd <wt> && …)`; skip worktrees whose path is gone | enforceable | not enforced: the script works on the cwd only (local-review-post.py:30) | script: `local-review-post.py --stack <file> <cmd>` (not drafted) |
| 12 | Each thread's filePath is relative to its own worktree; edits land there | restates | local-review-post.py:30; local-review-vscode README:30-33 | delete |
| 13 | The report sums the worktrees and adds a line per worktree | enforceable | not enforced | script: `stats` over a stack (not drafted) |
| 14 | A lower-PR edit reaches upper PRs only after a commit and `gh stack rebase`; name the worktrees that need the restack | judgment | — | keep |
| 15 | `list-actionable` returns `{active, comments_file, threads}` sorted by filePath then startLine, with the listed fields | restates | local-review-post.py:457-490 | delete, code says it |
| 16 | `active` false → say there is no review and stop; no threads → still run apply-results `[]`, then say so | judgment | apply-results returns Later threads (local-review-post.py:562-566) | keep, one line |
| 17 | A thread-id argument acts on that one thread in any stage, read from comments_file | enforceable | not enforced: list-actionable has no id filter (local-review-post.py:457-490) | script: `list-actionable --id <id>` (not drafted) |
| 18 | Group by file; read each file once | judgment | — | keep |
| 19 | `startLine` from list-actionable is 1-based; `anchor` is the code the comment was on | restates | local-review-post.py:476, 485 | delete |
| 20 | Locate by anchor and note; the line may have drifted | judgment | — | keep |
| 21 | `apply`/`apply-close` → make the change, adjusted by the user's replies, latest wins | judgment | — | keep |
| 22 | No request → do what the user's latest comment asks; change code only if it asks | judgment | — | keep |
| 23 | Wrong or unclear → leave the code; reply with reasoning or a question | judgment | — | keep |
| 24 | Default to implementing; push back only on correctness or security | judgment | — | keep |
| 25 | Suggestion block format: `💡 **Suggestion:**` diff, `- ` original, `+ ` replacement | restates | local-review-vscode/src/views/suggestChangePanel.ts:69-80 | delete |
| 26 | Apply a suggestion you agree with verbatim, as an exact old→new edit | judgment | — | keep |
| 27 | Record every outcome with one `apply-results` call, even `[]`; never hand-edit comments.json | restates | local-review-post.py:25-26, 493-511, 562-566 | keep the command only |
| 28 | Result semantics: applied closes apply-close threads, else To do tagged applied; reply → To do tagged Claude replied | restates | local-review-post.py:497-505, 547-560; src/stage.ts:40-47 | delete, code says it |
| 29 | Add `close: false` when the reply needs the user to act | judgment | — | keep |
| 30 | Pass `anchor` (exact, unique lines) when your edit removed or rewrote the thread's code | judgment | mechanics in local-review-post.py:506-510, 533-545 | keep |
| 31 | A reply is the complete message: reasoning, evidence, caveats, what is unverified, the decision left; Markdown; length follows content | judgment | — | keep (trim) |
| 32 | apply-results authors replies as claude, keeps fields and order, never deletes, reports {closed,…,bad_anchor} | restates | local-review-post.py:499-511, 568-572 | delete (keep "recheck missing/bad_anchor > 0") |
| 33 | Status report format: outcome lines plus a per-pass table from stats; omit zero lines | enforceable | not enforced: apply-results and stats print JSON (local-review-post.py:568-572, 613); "answered" vs "pushed back" is not recorded | script: `stats --table` (not drafted); keep the outcome split |
| 34 | Learn: after the report, fold generalizable applied isMine notes into ~/.claude/local-review/my-learnings.md per the learn skill, without asking | judgment | user dotfiles outside the repo | keep |
| 35 | Skip learning when my-learnings.md or ~/.claude/skills/learn/SKILL.md is missing | enforceable | not enforced; one file test | keep one line (a check costs more than the line) |
| 36 | A SessionStart hook injects my-learnings headlines into sessions | restates | unverifiable: no SessionStart hook in .claude/settings.json; it lives in user dotfiles | delete |
| 37 | Never distill pass-authored threads (team/guidelines/claude/codex/learnings); only the user's own | enforceable | not enforced; list-actionable marks `isMine` (local-review-post.py:479) | script: apply-results prints applied isMine notes as learn candidates (not drafted); keep one line |
| 38 | Run from the checkout where .vscode/local-reviews lives; in a stack, any worktree | restates | local-review-post.py:30 | delete |
| 39 | The extension shows threads inline; the user sets Base vs Compare; read whatever review is active | restates | stale: no Base/Compare picker; modes are Uncommitted/Whole branch plus Set Review Base (README:16-20, package.json); active review read at local-review-post.py:164-176 | delete |
| 40 | .gitignore covers .vscode/local-reviews/ | restates | .gitignore:95 | delete |

## .claude/skills/address-review/SKILL.md#description

651 bytes. 6 claims: 4 restates, 0 enforceable (0 already enforced), 2 judgment. Verdict: trim. Proposed (215 B): "Act on the Local Review threads the user handed to Claude (.vscode/local-reviews/): make or decline each change and answer in the thread. Use on /address-review or when the user asks to act on their review comments."

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Acts on threads handed to Claude in the Local Review extension (.vscode/local-reviews/) | restates | local-review-post.py:24 | keep short |
| 2 | Makes the asked changes, answers replies, pushes back in-thread, then closes or hands back | judgment | — | keep short |
| 3 | Returns Later threads to To do | restates | local-review-post.py:562-566 | delete |
| 4 | Helper scripts do selection and comments-file writes so it stays fast | restates | local-review-post.py:24-27 | delete |
| 5 | Distills generalizable comments into your learnings as a final step | restates | body step 5 | delete |
| 6 | Triggers: after triage in VS Code, /address-review, "act on my review comments" | judgment | — | keep |

## .claude/skills/review-as-team/SKILL.md

8171 bytes. 24 claims: 6 restates, 10 enforceable (0 already enforced), 8 judgment. Verdict: trim. Keep the reviewer prompt, the output spec and the merge call. The scope, base and diff procedure (~45 lines) and body formatting go to review-scope.mjs and post --findings. Stale: the priority sort is dead. The draft is 4.2 KB (from 8.2 KB).

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | One reviewer agent carries every team pattern; findings become Local Review threads | judgment | design | keep |
| 2 | Team rules live at .claude/review/team-rules.md | restates | .claude/review/team-rules.md:3 | keep the path in the prompt only |
| 3 | Don't read the team rules or the diff into main context | judgment | — | keep |
| 4 | No rule outside code blocks (awk) → tell the user and stop; under start-review skip the pass | enforceable | not enforced in code; team-rules.md:16 states the rule | script: `review-scope.mjs passes <diff>` → `team` (drafted) |
| 5 | A PR-number argument scopes to that external PR; skip detection | enforceable | not enforced | script: `review-scope.mjs diff <N>` (drafted) |
| 6 | Detect scopes with `git status --porcelain`, `git log @{u}..HEAD`, `gh pr view` | enforceable | not enforced | script: `review-scope.mjs scopes` (drafted) |
| 7 | Several scopes → AskUserQuestion limited to scopes with content; one → use it and announce | judgment | UX | keep |
| 8 | Model `opus`, effort `xhigh` unless the arguments name others (listed) | enforceable | not enforced: code-reviewer.md has no `model:` | pin `model: opus` in .claude/agents/code-reviewer.md; keep "arguments win" |
| 9 | Run `ensure-review` first; on failure report and stop | restates | local-review-post.py:240-258 exits 1 with the error | keep the command |
| 10 | Fresh mktemp diff file so concurrent worktree reviews don't collide | enforceable | not enforced | script: `review-scope.mjs diff` writes a fresh temp file (drafted) |
| 11 | Uncommitted = staged + unstaged + untracked (`show_untracked`); base = PR base → stack-parent → origin/HEAD → gh default (`base_branch`) | enforceable | partial only: .claude/scripts/stack-parent:2-3 covers the stack step | script: `review-scope.mjs base` (drafted) |
| 12 | One net diff against one base cancels an add-then-delete | restates | git diff semantics; review-scope.test.mjs "nets out" (draft) | delete (lives in the script) |
| 13 | Scope → diff command table | enforceable | not enforced | script: `review-scope.mjs diff <scope>` (drafted) |
| 14 | Reviewer: one `code-reviewer` Agent call with model and effort; the prompt template | judgment | .claude/agents/code-reviewer.md exists | keep |
| 15 | Output spec: the findings JSON shape every pass returns | enforceable | partial only: Codex's run is held to it by findings-schema.json via --output-schema; Claude agents' output is not validated | `post --findings` rejects findings missing spec fields (drafted, required keys only) |
| 16 | Suggestion only for a concrete change; in a stack, read each section in its worktree with paths relative to it | judgment | — | keep (inside the spec) |
| 17 | Merge findings on the same (file, line) with equivalent issues; union `flagged_by` | judgment | post dedups same author + tag + code only (local-review-post.py:364-399) | keep |
| 18 | Sort by priority, then file, then line | restates | stale/dead: the extension orders threads by file then line (localCommentsProvider.ts:76-77) | delete |
| 19 | Thread JSON `{file, line, endLine, author: team, body}`; body `[<category>] (team, flagged by <names>: <rule>)` | enforceable | not enforced | `post --findings` (drafted) |
| 20 | Suggestion block: `💡 **Suggestion:**` diff, a `- ` line per before line, `+ ` per after; copy before unchanged | enforceable | format from suggestChangePanel.ts:69-80; no script builds it | `post --findings` builds it (drafted) |
| 21 | Post with `local-review-post.py post` | restates | local-review-post.py:18-21 | keep the command |
| 22 | Tell the user "Posted N findings … Refresh, To do, /address-review" | restates | package.json localPrReview.refresh, stepThrough | keep one line |
| 23 | Only flag documented patterns; don't invent concerns | judgment | duplicates the prompt's "Raise nothing the file does not cover" | keep once (prompt) |
| 24 | Do not post to GitHub | judgment | — | keep |

## .claude/skills/review-as-team/SKILL.md#description

91 bytes. 2 claims: 1 restates, 0 enforceable (0 already enforced), 1 judgment. Verdict: keep. Already short. Proposed (86 B): "Review current changes against the team's reviewer patterns. start-review runs it too." It names the overlap, so an agent doesn't run both.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Reviews current changes against teammate review patterns | restates | .claude/review/team-rules.md; body | keep |
| 2 | Use before submitting a PR | judgment | trigger; start-review already runs it | trim to "start-review runs it too" |

## .claude/skills/review-as-codex/SKILL.md

7972 bytes. 26 claims: 5 restates, 9 enforceable (0 already enforced), 12 judgment. Verdict: trim. Keep the independence principle, the context rules, the prompt template and the codex exec gotchas, which no wrapper encodes yet. The scope and base detection, the 'useful commands' and the body formatting go to review-scope.mjs and post --findings. .github/workflows/codex-pr-review.yml is a separate CI review (codex-review label) that uses neither this skill nor its schema. The draft is 5.1 KB (from 8.0 KB).

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Claude gathers scope and context, Codex reviews the real checkout; Claude's summary isn't authoritative; never ask Codex to confirm Claude | judgment | — | keep |
| 2 | Argument forms: `uncommitted`, PR number, branch name vs its base | enforceable | not enforced | script: `review-scope.mjs scopes`/`base` (drafted) |
| 3 | Detect scopes with three commands in parallel | enforceable | not enforced | script: `review-scope.mjs scopes` (drafted) |
| 4 | Several scopes → ask; one → use it and announce | judgment | UX | keep |
| 5 | Base: never assume main; PR base → stack-parent → origin/HEAD → gh repo default | enforceable | partial only: .claude/scripts/stack-parent:2-3 covers the stack step | script: `review-scope.mjs base` (drafted) |
| 6 | Branch cut from something else (a release line) → ask which base | judgment | — | keep |
| 7 | Context: goal, checks already run, assumptions and decisions only when this session wrote the code, as checkable claims | judgment | — | keep |
| 8 | No risk opinions, no changed-file list, no pasted diff unless an external PR | judgment | — | keep |
| 9 | "Useful commands": git branch/status/diff --name-only, ls-files, gh pr view/diff | restates | git and gh CLIs | delete, code says it |
| 10 | Run `ensure-review` first; on failure report and stop | restates | local-review-post.py:240-258 | keep the command |
| 11 | `repo_root=$(git rev-parse --show-toplevel)`; run codex from there | restates | git | delete |
| 12 | Codex CLI available and wanted → run it; else print the prompt for the user | judgment | `codex` is not on PATH on this machine | keep |
| 13 | Invocation: `codex exec` not `codex review` (review ignores the prompt and --output-schema); --output-schema + -o; no scope flags; stdin </dev/null or it hangs | enforceable | not enforced; unverifiable here (codex not installed) | script: `.claude/scripts/codex-review.sh <prompt> <findings> [model] [effort]` (not drafted) |
| 14 | Fresh `mktemp` findings file | enforceable | not enforced | same wrapper |
| 15 | Model `gpt-6-astra`, effort `xhigh` unless named; resolve short names via `codex debug models` visibility; always pass effort | enforceable | not enforced; unverifiable here | same wrapper (defaults in one place) |
| 16 | Always `--sandbox read-only` | enforceable | not enforced locally; CI's codex-pr-review.yml:190 sets read-only for its own review only | same wrapper |
| 17 | Output spec is review-as-team's, mirrored by findings-schema.json | restates | findings-schema.json:6-42 matches the spec's fields and category enum | delete (the schema is the spec) |
| 18 | Scope paragraph: uncommitted form, or branch/PR "git diff <base>...HEAD" | judgment | prompt text | keep |
| 19 | Omit Goal, Already-run and the assumptions section when empty | judgment | — | keep |
| 20 | Prompt body: only problems worth fixing (bugs, edge cases, security, error handling, missing tests, misleading names); skip style; unsure → omit; don't modify files | judgment | prompt | keep |
| 21 | External PR not checked out → include fetch instructions or the diff's location | judgment | — | keep |
| 22 | Thread `{file, line, endLine, author: codex}`; body `[<category>] (codex)` | enforceable | not enforced | `post --findings --author codex` (drafted) |
| 23 | Suggestion block for a Codex suggestion | enforceable | not enforced | `post --findings` (drafted) |
| 24 | Discard a finding only if clearly invalid after checking the file | judgment | — | keep |
| 25 | Post with `local-review-post.py post`; tell the user to Refresh | restates | local-review-post.py:18-21; package.json localPrReview.refresh | keep the command |
| 26 | Don't post to GitHub unless asked | judgment | — | keep |

## .claude/skills/review-as-codex/SKILL.md#description

130 bytes. 2 claims: 2 restates, 0 enforceable (0 already enforced), 0 judgment. Verdict: trim. Proposed (66 B): "Independent Codex review of current changes in the local checkout." How Claude prepares scope, base branch and context is body detail.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Codex independently reviews current changes in the local checkout | restates | body | keep |
| 2 | Claude prepares scope, base branch and context | restates | body steps 1-3 | delete |

## .claude/skills/review-as-codex/findings-schema.json

1345 bytes. 0 claims: 0 restates, 0 enforceable (0 already enforced), 0 judgment. Verdict: keep.

asset: the --output-schema for codex exec; mirrors review-as-team's output spec; only consumer review-as-codex/SKILL.md:142. Draft post --findings accepts its {findings:[...]} shape directly.

## .labsbox/review-skills/test-review/SKILL.md

1385 bytes. 9 claims: 0 restates, 0 enforceable (0 already enforced), 9 judgment. Verdict: keep. Prompt for the external LabsBox reviewer, not loaded by Claude Code. All judgment and already short. Its relative link resolves (wallet-architecture.md:873 Testing strategy), and pr-policy.mjs:138-139 checks links when the file changes.

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | Applies the wallet Testing strategy and write-tests rules to tests a PR adds or changes, and src changes made only for a test | judgment | link resolves: wallet-architecture.md:873; .claude/skills/write-tests/SKILL.md exists | keep |
| 2 | Read code; run nothing | judgment | LabsBox runtime is external to the repo | keep |
| 3 | Every finding is non-blocking | judgment | LabsBox config is external | keep |
| 4 | A finding names the broken rule and quotes the code | judgment | — | keep |
| 5 | Recommend deleting only when a kept test asserts the outcome; name it; never another flagged test | judgment | — | keep |
| 6 | Never flag a test that earns its place | judgment | — | keep |
| 7 | Read the code under test before calling a test redundant; unsure → silent | judgment | — | keep |
| 8 | At most five findings, most test code removed first; group same-rule tests in a file into one | judgment | — | keep |
| 9 | Finding format: rule, one-sentence reason, fix (with example) | judgment | — | keep |

## .labsbox/review-skills/test-review/SKILL.md#description

139 bytes. 2 claims: 1 restates, 0 enforceable (0 already enforced), 1 judgment. Verdict: keep. Read by LabsBox, not in Claude Code's skill list. Proposed (110 B): "LabsBox pass: checks the tests a PR adds or changes against the wallet Testing strategy and write-tests rules."

| # | claim | class | evidence | proposed mechanism |
|---|---|---|---|---|
| 1 | LabsBox review pass | restates | path .labsbox/review-skills/ | keep |
| 2 | Applies the Testing strategy and write-tests rules to tests a PR adds or changes | judgment | — | keep |

## Drafts

- `.claude/scripts/review-scope.mjs` + `review-scope.test.mjs` (new; `scripts/run_test.sh:30` already collects `.claude/scripts/*.test.mjs`). `scopes`, `base`, `diff <scope> [out]` and `passes <diff>` replace the scope detection, `show_untracked`/`base_branch` helpers, scope→command table and pass-skip rules written out in review-as-team, review-as-codex and start-review. Behavior is the skills' own: base = PR base → stack-parent → origin/HEAD → gh default; one net diff per scope plus untracked files. The one addition is `scopes.ahead` (commits on HEAD not on origin/<base>), so "Full branch" can be offered only when it has content. 4 tests pass; prettier-clean.
- `.claude/scripts/local-review-post.py` (`post --findings [--author NAME]`). Builds each thread's `[<category>] (<label>)` header, the `💡 **Suggestion:**` block and `passes` from findings in the output spec, accepting Codex's `{ "findings": [...] }` file as-is. It replaces the three hand-written body/suggestion/passes recipes. Plain `post` is unchanged. Smoke-tested in a temp repo: codex, team, scope and legacy items and a missing-field error. No sibling test exists.
