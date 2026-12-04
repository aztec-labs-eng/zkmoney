---
name: create-pr
description: Open a draft PR for the current branch, stacked with its sibling sub-issues' PRs and assigned to the requester, with a Motivation/Approach/Changes body, an Excalidraw diagram and the ci-draft label. Use when the user asks to open, create or submit a PR.
argument-hint: "[title]"
---

# Create a pull request

Each PR implements one Linear sub-issue, and each sub-issue has exactly one PR. Its umbrella issue is the sub-issue's parent.

## 1. Gather context

Run these in parallel:

- `git status` (never `-uall`)
- `git log origin/main..HEAD` and `git diff origin/main...HEAD`. For a branch that builds on another open PR's branch, diff against that branch instead.

Find the sub-issue in the conversation, the plan or the branch name, and read it with the Linear tools. If there is none, run the `linear-issues` skill for this branch, and use the sub-issue it creates. Then look for a PR that already names it:

```bash
gh pr list --state all --search "ZKM-<n> in:title" --json number,title,state,url
```

If one exists, stop and report it. A follow-up goes into that PR as a new commit.

Done when you know the sub-issue, its umbrella, the base branch and every commit on the branch.

## 2. Check the local review

The hook on `gh pr create` refuses a PR unless a `start-review` on this branch reviewed its head or a commit below it. `start-review` records `<commit> <branch>`:

```bash
cat "$(git rev-parse --git-path local-review-head)" 2>/dev/null
```

- No record, another branch, or a commit that `git merge-base --is-ancestor <commit> HEAD` rejects: run the `start-review` skill. Wait for the engineer to triage its threads and for `address-review` to act on them.
- Commits follow the reviewed one: list them with `git log --oneline <commit>..HEAD`, and ask the engineer whether they need another review. Commits that apply review threads need none.

Done when a review covers the branch's head or the engineer says it needs none.

## 3. Draw the diagram

Draw at least one diagram with the `excalidraw-skill` skill and render it to PNG. Show the change: a code-change diagram, or Before and After side by side. Put the PNG on the `<branch>-pr-assets` branch and link it through the commit, as §3 and §4 of the [pr-screenshots skill](../pr-screenshots/SKILL.md#3-put-the-images-on-an-assets-branch) do.

Done when the push prints `pushed <commit>` and you have the image link.

## 4. Write the title and body

**Title.** Conventional-commit style, under 70 characters, ending with the sub-issue ID: `fix(web-wallet): keep the balance during a resync (ZKM-1234)`. If `$ARGUMENTS` holds a title, use it. Name the sub-issue, never the umbrella: Linear closes the issue that a merged PR's title names.

**Body.** Exactly these sections, at most 400 words not counting code, images and the closing links:

```markdown
## Motivation

Why the change exists: the problem, or the bug and how a person hits it. Two to four sentences.

## Approach

How it works, in concepts and subsystems, not files. Two to four sentences.

![<alt text that states the diagram's point>](https://github.com/aztec-labs-eng/zkmoney/blob/<commit>/diagram.png?raw=true)

## Changes

- **<package or area>**: what changed and why.

Closes https://linear.app/aztec-labs/issue/ZKM-<n>
Part of https://linear.app/aztec-labs/issue/ZKM-<umbrella>
```

`Closes` names the sub-issue, and Linear closes it when the PR merges. `Part of` names the umbrella, which stays open. Linear reads a magic word followed by a bare ID or URL, not a Markdown link.

The body describes what the code is. Decisions, history and test inventories belong in Linear. Leave out a footer, a checklist and a test plan.

Count the words:

````bash
awk '/^```/{c=!c; next} !c && !/^!\[/ && !/^(Closes|Part of) [^ ]*ZKM-[0-9]+[^ ]*$/' body.md | wc -w
````

Then run a `writing-well` pass over the title and every sentence of the body.

Done when the count is at most 400 and the writing-well pass changes nothing more.

## 5. Open the draft

Push with `git push -u origin HEAD`. Then open the PR as a draft.

All open PRs of one Linear umbrella form one `gh stack`, ordered so each PR builds on the one below. Find the umbrella's other open PRs by searching their sub-issue IDs: `gh pr list --state open --search "ZKM-<m> in:title"` for each sibling sub-issue.

- No sibling has an open PR: `gh pr create --draft --base main --title "<title>" --body-file body.md`.
- Siblings have open PRs: build the branch on the top PR's branch, then link it into their stack with `gh stack link --base main <sibling PRs, bottom first> <branch>`. This creates the PR. Set its title and body with `gh pr edit <branch> --title "<title>" --body-file body.md`. If `gh pr view <branch> --json isDraft` shows `false`, run `gh pr ready --undo <branch>`.

Never pass a feature branch to `gh pr create --base`. Check a stack with `gh stack view`.

Assign the PR to the person who asked for it, so that people can filter PRs by assignee: `gh pr edit <branch> --add-assignee @me`.

Add the label that starts CI on a draft: `gh pr edit <branch> --add-label ci-draft`. A request to open a PR is the user's consent to that label.

Done when `gh pr view <branch> --json isDraft,labels,assignees,url` shows a draft with `ci-draft` and an assignee. Return the URL.

---

Adapted from `create-pr` in github.com/dbanks12/agent-config. MIT License, Copyright (c) 2026 David Banks.
