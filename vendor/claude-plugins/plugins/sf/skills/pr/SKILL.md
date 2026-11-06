---
name: pr
description: This skill should be used when the user asks to "open a PR", "push this to the PR", or "update the PR". Also runs as /sf:pr. Commits by explicit path to a feature branch, pushes, and opens or updates the pull request with a description a reviewer can approve from. Not for reviewing a change, including "review and open a PR", which sf:review --create-pr handles before invoking this skill.
argument-hint: "[paths] [--draft] [--no-feedback-request]"
---

# Open or update a pull request

Being invoked is the request to push. Every push in a run is fast-forward
only: when one is rejected, stop and report it, and ask before rebasing
onto or merging the remote branch. Approving and merging stay with a
person. The commands below are GitHub's `gh`; on GitLab, do the same with
`glab`, whose commands, flags, and states differ.

## 1. Scope and state

Parse `$ARGUMENTS`: optional paths, `--draft`, and `--no-feedback-request`.
What ships:

- **Paths given**: those paths.
- **No paths, after work in this conversation**: the commits this
  conversation made and the files it changed, staged, unstaged, or
  untracked. Files already dirty at the conversation's first `git status`
  that it did not edit stay out, untouched.
- **No paths, otherwise**: the current branch's commits since its merge
  base with the default branch, plus its uncommitted changes.

In one shell command, so that a failing lookup cannot cancel the others,
find:

- the default branch by name: `git symbolic-ref --short
  refs/remotes/origin/HEAD` without its `origin/` prefix, else `gh repo
  view --json defaultBranchRef`, rather than assuming `main`;
- the branch's PR, `gh pr view --json
  number,url,state,isDraft,author,baseRefName,body` (it fails when there is
  none), and your login, `gh api user --jq .login`;
- what is uncommitted and unpushed, `git status --short --branch`;
- recent `git log`, for the commit convention.

Only a PR whose `state` is `OPEN` counts as the branch's open PR. It is
someone else's PR when its author is not your login.

From the conversation, collect the intended outcomes; the Linear issue
(when the conversation names none and the branch's open PR is yours, the
one issue in the links step 5 put at the end of its description) and,
for a triaged bug, the triage comment URL and the reproduction; the
validation that ran and its results; the findings `sf:review` left open and
the checks still failing; and the screenshots `sf:review` or `sf:ui-review` took,
with the page, viewport, and state each shows, and any note that a still
cannot show the change.

Decide two things now:

- **Shape**: a bug fix when correcting wrong behavior is the PR's main
  purpose (from `sf:bugfix`, a bug-labelled issue, a `fix:` change);
  otherwise the general shape.
- **Draft**: when `--draft` was passed, a check the change broke still
  fails, a `major` finding is still open, or step 4 cannot capture or redo
  the visuals the change needs. A visuals reason line an earlier run left
  stays until step 4 redoes them or the user says the PR needs none.

Then:

- When there is nothing to commit or push, the open PR already describes
  the change, its draft state already matches the decision above, and it
  has no visuals reason line, do step 6.5, say so, and go to step 8.
- When the request is only to update the description, go to step 5 and
  skip the push in 6.1.
- When the request is only a push and there is no open PR, do steps 2, 3,
  and 6.1, then ask whether to open one; on a yes, continue from step 4.

## 2. Branch

On the default branch or a detached HEAD, create a feature branch named by
the project's and user's conventions, with the Linear issue ID when there
is one. When the branch has only a merged or closed PR, or its open PR
covers different work, ask whether to start a new branch. On a yes, create
it from the default branch, cherry-pick the commits that ship, and bring
the uncommitted changes along; the new branch has no open PR.

## 3. Commit

Before committing, ask once about everything that needs it:

- untracked files this conversation did not create;
- unpushed commits on the branch outside what ships, which the push would
  publish;
- when what ships is this conversation's work (no paths, or paths a calling
  workflow took from it), files that also hold edits from before it;
- in the "No paths, otherwise" case, the uncommitted files, listed.

Stage the in-scope files by explicit path and commit only those paths
(`git commit -- <paths>`), so anything else already staged stays staged and
out of the commit. Use a message in the commit convention from step 1.

## 4. Visuals

When this change alters UI or architecture, or anything an open PR's
Before / after section shows, or the PR has a visuals reason line, invoke
`sf:pr-visuals` with `--apply` and the open PR, or the in-scope paths when
there is none yet. Give it what step 1 has: the PR's number and base, its
current Before / after section, the screenshots and notes, and, for a bug
fix, the reproduction for Before to show. It publishes the media and
returns the Before / after section for step 5, or says what it could not
capture (a draft reason, step 1).

## 5. Write the description

The reader is a human reviewer who should be able to approve with high
confidence from the description alone, without knowing this part of the
codebase. Describe everything the PR merges (`git diff
origin/<base>...HEAD`, where the base is the open PR's `baseRefName`, else
the default branch), not only this conversation's part.

When this run opens the PR, start with merge requirements whenever any meet
"What qualifies" in `../merge-requirements/SKILL.md`, in that skill's
Format. A draft, new or already open, carries a one-line reason next, or
first when there are no merge requirements.

**A bug fix**:

1. `## Context`, only when the Problem cannot be followed without it: at
   most one paragraph that sets the scene.
2. `## Problem`: one short paragraph whose first few sentences make clear
   what goes wrong and why it is worth fixing. Tell it as a concrete
   example, with people such as Alice and Bob and realistic values.
3. `## Solution`: one paragraph, as simple as it can be, on how this PR
   makes the problem go away.
4. `## Changes`: a short list of what changed, then the Before / after
   section from step 4.
5. Technical, collapsed (below): only what a reviewer needs that the
   sections above and the diff do not already show, such as
   implementation choices they would question, the regression test,
   validation results worth reading, what to check by hand, and the review
   findings left open.

**Any other PR**:

1. `## Summary`: one paragraph on the outcome and why it matters.
2. `## Changes`: as for a bug fix.
3. Technical, collapsed: as for a bug fix, with the tests added or changed
   in place of the regression test.

Include Technical only when it holds something by that test. A version
bump, or a change the diff already explains, has none: how the change was
produced and steps still left to the author are not for the reviewer.
When it is included, write it collapsed:

```html
<details>
<summary><h2>Technical</h2></summary>

...

</details>
```

End the description with links to the Linear issue and the triage comment,
when there are any.

Context, Problem, Solution, and Summary are plain English, with no file or
line references and no project jargon. Leave out a section that has nothing
to say. Before publishing, reread those sections as that reviewer would,
and rewrite any sentence they would have to look something up to follow.

Title a new PR by the repository's convention for PR titles (`gh pr list
--state merged --limit 10`), else by its commit convention, with the Linear
issue ID when that convention carries one.

## 6. Push, then open or update

1. Push the branch, `git push -u origin <branch>` the first time.
2. Write the body to a file in the session's scratchpad or temp directory.
3. **Open PR**: replace only the sections this change affects. Keep the
   merge requirements as `sf:merge-requirements` left them. When step 4
   returned a `### Before / after` section, put it in place of the old one,
   or after the list of changes when there is none; when it said the PR no
   longer needs one, remove it; when it could not redo the visuals, keep the
   old section with a first line naming the clips that are out of date and
   why. Beyond that, edit only the list of changes.
   Add step 5's draft reason line when step 1 decided
   on a draft, and remove it when no reason holds, reporting that the PR
   can be marked ready. Update the PR with `gh pr edit <PR> --body-file <file>`,
   and when step 1 decided on a draft and it is not one yet, run `gh pr
   ready <PR> --undo`. On someone else's PR, or a description that does
   not use these headings, keep its structure, add to it, and report the
   draft reasons instead of turning it into a draft.
4. **No open PR**: `gh pr create --base <default branch> --title <title>
   --body-file <file>`, with `--draft` when step 1 decided on a draft.
5. Unless `--no-feedback-request` was passed, invoke
   `sf:pr-feedback-request` with the PR's URL to ask its reviewers how easy
   it was to review: on a new PR straight after `gh pr create`, so its
   comment comes first; on an open PR after 6.3, or straight from step 1
   when there is nothing to push. When it fails, report that and carry on.

## 7. Sync merge requirements

When the PR was open before this run, run the Sync step of
`sf:merge-requirements` with `--apply`.

## 8. Link the Linear issue

When step 1 found a Linear issue the work is for, invoke `sf:linear-sync`
with `link <ID> <PR URL>`, even when step 7 failed. It never holds up the
PR; carry what it reports into step 9.

## 9. Report

When another sf skill invoked this one, put these in its summary instead of
a separate report:

- the PR URL, and whether it is a draft and why;
- the branch and the commits pushed;
- the visuals added, or the files the user must attach by hand;
- the feedback request's result, or why step 6.5 did not run;
- the merge requirements still open;
- the Linear updates `sf:linear-sync` made or could not make;
- files left out of the commit, and why.

## Skill references

In Claude Code, invoke `sf:pr-visuals`, `sf:linear-sync`,
`sf:merge-requirements`, and `sf:pr-feedback-request` with the Skill
tool. In other agents, read the sibling `SKILL.md` under
`../pr-visuals/`, `../linear-sync/`, `../merge-requirements/`, or
`../pr-feedback-request/` and follow it.
