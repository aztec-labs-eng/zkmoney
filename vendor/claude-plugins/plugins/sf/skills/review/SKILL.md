---
name: review
description: This skill should be used when the user asks to "review my changes", "review this PR", "review the diff", "check this branch", "code review", or "review and open a PR", passes a PR URL for review, and whenever the sf:implement or sf:bugfix workflow reaches its review step. Also runs as /sf:review. Runs the project's format, lint, and check commands, then code-review, simplify, and the other review skills that fit the change (sf:ui-review for UI) in parallel sub-agents, fixes the findings worth fixing, and reviews those fixes once more. With --report-only it only reports; with --create-pr it then opens a pull request through sf:pr.
argument-hint: "[PR URL | branch | commit range | paths] [--report-only] [--create-pr]"
---

# Review a change

Reviewers report; this skill decides on every finding and makes every fix.
Scale the work to the change: a one-line fix gets the checks, `code-review`,
`simplify`, and a two-line report.

Below, `snapshot.sh` means
`sh "${CLAUDE_PLUGIN_ROOT}/skills/review/scripts/snapshot.sh"`. It prints a
git tree id for the working tree as it is now, untracked files included,
without touching the index.

## 1. Scope, mode, and outcomes

Parse `$ARGUMENTS`: an optional scope, `--report-only`, and `--create-pr`.

- **No scope, after work in this conversation** (for example from
  `sf:implement`): the commits this conversation made and the files it
  changed, staged, unstaged, or untracked. The base is HEAD at the
  conversation's first `git status` (`git reflog` finds it after later
  commits). Files already dirty then that this conversation did not edit
  are out of scope: list them and leave them as they are. Say when an
  in-scope file also holds such earlier edits.
- **No scope, otherwise**: the current branch's commits since its merge base
  with the default branch, plus all uncommitted and untracked changes.
- **Paths**: what the matching no-scope case covers, limited to those paths.
- **Branch or commit range**: that scope. For a branch, diff from the merge
  base with the default branch.
- **PR URL or number**: the PR's diff from its merge base with its base
  branch (`gh pr diff`, `glab mr diff`).

Find the default branch with `git symbolic-ref --short
refs/remotes/origin/HEAD`, else `gh repo view --json defaultBranchRef`,
rather than assuming `main`. Compute merge bases against the remote-tracking
ref (`origin/<name>`), which a stale local branch cannot skew; use the bare
name for branch names and a PR's base.

The scope is **local** when its tip is checked out here: no scope or paths,
the current branch, a range ending at HEAD, or a PR whose head commit is
HEAD. A local scope also covers uncommitted changes to the files it
touches; list other dirty files as out of scope. When the scope is not
local, reviewers read files at its tip (`git show <tip>:<path>`, or a
detached worktree of the tip under the scratchpad) and step 2 is skipped.

A local scope runs in **fix mode** unless `--report-only` is passed.
Everything else is **report-only**, which changes no files: step 2 records
failures and formats and fixes nothing, step 5 verifies each finding and
fixes none, and steps 6 and 7 are skipped, `--create-pr` included (say so
when it was passed). State the scope, base, and mode in one line.

Establish the intended outcomes, the observable behavior the change should
deliver: from the conversation for a plain request, the Linear issue
(through the session's Linear integration) when the task references one,
or the PR description. Note the constraints and decisions from the
conversation that bear on the change. Reviewers judge the change against
these.

## 2. Deterministic checks

In fix mode, run `snapshot.sh` first and keep its id as the start snapshot.

Find the checks the project already defines: formatter, linter, typecheck,
tests, and any project skill or script that wraps them. Look in the
project's instructions (`CLAUDE.md`, `AGENTS.md`, `README`, contributing
docs), package scripts, `Makefile` or `justfile`, pre-commit config, and the
CI workflows. Run them before the reviewers so they read formatted,
lint-clean code:

1. Formatters and lint autofixes, on the in-scope files, when CI or a
   pre-commit hook enforces them; otherwise leave formatting alone so lines
   the change did not touch stay as they are. When a tool only runs
   repo-wide, use its check mode and fix the in-scope files it flags.
2. Lint, typecheck, the tests that cover the change, and a build when it is
   cheap.

Fix failures the change caused. Report a failure in code the change does
not touch as pre-existing. Files this review edits, here or in step 5,
join the in-scope paths. When the invoking workflow already ran a check on
the current tree, reuse its result. When a check cannot run, record why.

## 3. Pick the reviewers

Always run `code-review` and `simplify`. Add each other review skill
available in the session, other than `sf:review`, whose description fits
what the change touches, for example:

- `sf:ui-review` when the change touches UI: components, templates,
  stylesheets, design tokens, visible copy, or interaction states.
- A security review when the change touches auth, user input, secrets, or
  persistence.
- A test-quality review when the change adds or rewrites tests.
- A language- or framework-specific review skill for the changed code.

Pick only skills that run unattended, report findings, and cover ground the
others leave; skip a second general code reviewer and skills that post to
GitHub or elsewhere.

When `code-review`, `simplify`, or both are missing from the session, run
one general reviewer in their place with this brief: does the change
deliver each outcome (edge cases, error and null paths); what could it
break (callers, contracts, schemas, weakened checks); does it fit the
existing architecture and reuse existing utilities, with no leftover debug
or dead code; is changed behavior covered by tests that assert the right
thing; and is input, auth, secret, or persistence handling sound.

## 4. Review in sub-agents

For a local scope, run `snapshot.sh` and keep its id as the review snapshot,
and write `git diff <base> <review snapshot> -- <in-scope paths>` to a
patch file at an absolute path in the session's scratchpad or temp
directory. Otherwise write the scope's own diff there.

Note HEAD, the branch, and `git stash list`, then start one sub-agent per
reviewer, all in the same turn. In Claude Code, start each reviewer with
the Agent tool's `opus` model (the newest Opus) at `xhigh` effort; on other
hosts, with their strongest model and reasoning effort. A sub-agent sees
nothing of this conversation and cannot ask the user anything, so each
prompt carries:

- the skill to invoke with the Skill tool and its arguments. `code-review`
  sees only its arguments: pass the level `xhigh` (its depth, apart from
  the sub-agent's effort) and then its target, the PR number for a PR, the
  branch for a scope that includes commits, or nothing for uncommitted work
  alone. The sub-agent keeps the findings that fall inside the patch;
- that the run is report-only: return findings and change nothing, with no
  edits, staging, commits, stashes, checkouts, or branch switches in this
  working tree (a separate worktree under the scratchpad is fine), and no
  posts to GitHub, Linear, or anywhere else; screenshots and other output go
  under a given scratchpad directory;
- the patch file and the base, to review exactly that diff in place of any
  diff the skill would compute itself, and the scope's tip when files must
  be read with `git show`;
- the intended outcomes, the constraints and decisions, the ticket or spec
  text when there is one, and step 2's results;
- the out-of-scope files, and the in-scope files that hold edits from before
  this conversation;
- the return shape: each finding with severity (`major` blocks merging;
  `minor` and `suggestion` do not), file and line, the problem, its impact,
  and a fix direction; "no findings" for a clean change; the paths of any
  screenshots, each with the page, viewport, and state it shows; and any
  note that a still cannot show the change.

While they run, check the change against each intended outcome and for
changed behavior no test covers, without editing anything.

When the reviewers have returned:

- If HEAD, the branch, or the stash list changed, stop and tell the user.
- For a local scope, run `snapshot.sh`. If it differs from the snapshot
  taken just before the reviewers started (the review snapshot in this
  step), a reviewer changed files: undo every change between the two from
  the repository root with `git diff --binary <after> <before> | git
  apply`, report the after snapshot's id so the changes can be recovered,
  and treat the edits as findings.

When the host cannot start sub-agents, run each reviewer in turn in this
context and keep each one's findings separate.

## 5. Verify and fix

Merge findings that several reviewers raised about the same spot, and add a
finding for each intended outcome the change does not deliver and for
changed behavior no test covers. For each finding:

- **Verify** it against the code. Reviewers are sometimes wrong.
- **Fix** it, in fix mode, when it is real and worth the change: a bug, an
  unmet outcome, a regression, a failing check, a clear simplification or
  reuse. Make the smallest change that follows the project's conventions.
- **Leave** it, with a one-line reason, when it is wrong, out of scope, a
  matter of taste the project's conventions do not settle, or costs more
  than it buys. Leave a `major` only with evidence: a file and line or a
  command's result.

In fix mode, re-run the step 2 checks that the fixes affect.

## 6. Review the fixes once

Run `snapshot.sh`. If it equals the review snapshot, nothing was fixed.
Otherwise write `git diff <review snapshot> <new snapshot> -- <in-scope
paths>` to a patch file. Run `code-review` on it once more as in step 4,
with the same model, prompt, and checks after it returns, comparing against
the new snapshot rather than the review snapshot, plus each other step 4
reviewer whose ground the fix diff touches (`simplify` only when a fix went
beyond its own suggestions). Give each the findings the fixes addressed and
every `major` left open with its reason. Handle what they find by step 5,
with no further round.

## 7. Pull request (`--create-pr` only)

Invoke `sf:pr` with the in-scope paths.

## 8. Report

Lead with a one-line verdict, then:

- scope, base, and mode;
- each check that ran and its real result, and each one that could not run
  and why;
- the reviewers that ran, with a few words on why each extra one was picked;
- findings fixed, one line each;
- findings left open, most severe first: severity, file and line, the
  problem, its impact, and the fix direction or the reason it was left;
- in fix mode, whether the tree now differs from the start snapshot, so a
  calling workflow knows to re-run its own validation;
- the screenshots the reviewers took, with the page, viewport, and state
  each shows, and any note that a still cannot show the change;
- the PR URL, when one was opened.

## Skill references

In other agents, read the sibling `SKILL.md` under `../ui-review/` or
`../pr/` and follow it, and run `snapshot.sh` from `scripts/` beside this
file.
