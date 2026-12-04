---
name: finish-pr
description: Take an open PR from draft to mergeable. A lean diff and body, then optionally Greptile to 5/5, CI and the merge. Use when the user asks to finish, ready, land or merge a PR, or to get it through Greptile.
argument-hint: "[ready|greptile] [ci] [merge]"
---

# Finish a pull request

Run the steps in order on the PR for the current branch. Find it with `gh pr view --json number,url,baseRefName,isDraft,labels`. If no PR exists, stop and ask.

Arguments:

- `ready`: run step 3 after `gh pr ready`.
- `greptile`: run step 3, but keep the PR a draft.
- `ci`: run step 4.
- `merge`: run steps 4 and 5. Step 5 runs last.

The bar for every fix in this skill is a **real problem**: a defect a user could hit, such as wrong funds movement, a crash, data loss, a security hole, or a broken flow. A break of the [wallet guidelines](../../../docs/conventions/wallet-architecture.md) is a real problem in the code they cover. Style preferences, speculative hardening and "consider also" ideas are not. Record them as rejected and move on.

`start-review` reviews a branch before its PR opens. Check its record as [create-pr](../create-pr/SKILL.md#2-check-the-local-review) does, and run `start-review` only when no review covers the head.

## 1. Trim the change

Read the full branch diff again. Rewrite in new commits:

- Scope: revert each change that falls outside the sub-issue the title names, unless the user asked for it.
- Comments: apply the comment rules in `CLAUDE.md`. Delete comments that restate the code or narrate the change.
- Tests: follow the `write-tests` skill. Delete tests that only restate the implementation, check a constant, or duplicate another test's case. Merge near-identical cases into one table. Keep every test that guards a real problem.

Run the touched test files, then the affected packages' tests and typecheck once, as `CLAUDE.md` describes.

Done when they pass, every change outside the sub-issue is reverted or was asked for, and no comment or test breaks the rules above.

## 2. Check the title and body

Hold the title and body to the [create-pr rules](../create-pr/SKILL.md#4-write-the-title-and-body): the sub-issue ID in the title, Motivation, Approach and Changes in at most 400 words, at least one Excalidraw diagram, the `Closes` and `Part of` lines, and a writing-well pass. Rewrite what the branch changed since the PR opened. Update the body with `gh pr edit --body-file`.

Done when the rendered body meets every rule and shows its diagram.

## 3. Reach Greptile 5/5 (`ready`, `greptile`)

Push all commits. With `ready`, run `gh pr ready`. With `greptile`, keep the draft. In both cases ask for a review with `gh pr comment --body "@greptileai"`.

Wait for Greptile's summary comment, which it edits in place. Read its score:

```bash
gh api "repos/aztec-labs-eng/zkmoney/issues/<pr>/comments" \
  --jq '.[] | select(.user.login == "greptile-apps[bot]") | .body' \
  | grep -o 'greptile_confidence_score:[0-9]'
```

List the open Greptile threads:

```bash
gh api graphql -F n=<pr> -f query='query($n:Int!){repository(owner:"aztec-labs-eng",name:"zkmoney"){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved path line comments(first:1){nodes{author{login} body}}}}}}}' \
  --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not) | select(.comments.nodes[0].author.login == "greptile-apps")'
```

Fix each real problem in a new commit, and reply to its thread with the commit. Reply to the others with a one-line reason. A reply leaves the thread open, so resolve each answered thread with the `resolveReviewThread` mutation. Push, then ask for a new review with `@greptileai`. Each summary also lists findings outside threads: treat them the same way.

Poll with Monitor every 30 seconds. Stop after 30 minutes without a new review, and report.

Done when the score is 5 and no Greptile thread is open, both on the latest pushed commit.

## 4. Watch CI (`ci`, `merge`)

Push all commits. If the PR is a draft without `ci-draft`, add it with `gh pr edit --add-label ci-draft`. Watch the checks with `timeout 3600 gh pr checks --watch`. For each failure, read the job log with `gh run view --log-failed`.

If the cause is clear and the fix is small, fix it in a new commit, push, and watch again. Otherwise stop and report the failure with the log excerpt. A flake gets a `.test_patterns.yml` retry entry, as `CLAUDE.md` describes, not a rerun.

Done when `gh pr checks` shows every check passing on the latest commit, or every failure is reported. A rerun that passes leaves the earlier failure red, so it does not count as green.

## 5. Merge (`merge`)

Merge only when all of these hold on the latest pushed commit: Greptile 5/5 with no open thread, a human approval, every check green, and no conflicts. If any fails, stop and report it.

Merge with the repository's allowed method, for example `gh pr merge --squash`. Never pass `--admin` or bypass branch protection.

Done when GitHub shows the PR as merged.

## Report

List each reverted change and Greptile comment with its disposition, the commits you added, the final Greptile score, the CI state and the merge result.

---

Adapted from `finish-pr` in github.com/dbanks12/agent-config. MIT License, Copyright (c) 2026 David Banks.
