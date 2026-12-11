---
name: address-review
description: Act on the Local Review threads the user handed to Claude (.vscode/local-reviews/): make or decline each change and answer in the thread. Use on /address-review or when the user asks to act on their review comments.
argument-hint: "[thread-id] (default: every thread With Claude)"
allowed-tools: [Bash, Read, Edit, Write]
---

# Address Review

Act on the Local Review threads that the user handed to Claude (stage `claude`, shown as With Claude), without asking for approval, and record every outcome. `$S` is `<repo_root>/.claude/scripts`, where `<repo_root>` is `git rev-parse --show-toplevel`.

**The threads are the only place the user reads your answers.** Everything they need from a thread goes in that thread's reply. The chat gets only the step 4 report and the step 5 learnings lines. Anything said only in the chat is lost.

## Stacks

Find the newest stack file that names this worktree:

```bash
ls -t "$(git rev-parse --path-format=absolute --git-common-dir)/local-review/stacks/"*.json 2>/dev/null \
  | xargs -r grep -lF "\"$(git rev-parse --show-toplevel)\"" | head -1
```

When there is one, run steps 1–3 in each of its worktrees that still exists, bottom PR first, as `(cd <wt> && python3 $S/local-review-post.py <command>)`. The report sums the worktrees and adds a line per worktree with its count of threads handled. An edit in a lower PR reaches the PRs above it only after a commit and `gh stack rebase`. If you edited a lower worktree, end the report with the worktrees above it that need the restack.

## Steps

1. **Get the threads.** Run `python3 $S/local-review-post.py list-actionable`. If `active` is false, tell the user there is no review and stop. If `threads` is empty, still run step 3 with `[]` (it returns Later threads to To do), then tell the user nothing was With Claude. With a `thread-id` argument, act on that thread only, in any stage, reading it from `comments_file`.

2. **Act, one file at a time.** Read each file once and make all its edits. Find each spot from the thread's `anchor` and `note`: `startLine` may have drifted.
   - `request` is `apply` or `apply-close`: make the change the note asks for, as the user's replies adjust it. The latest reply wins.
   - No `request`: do what the user's latest comment asks, which is the note on their own thread (`isMine`) and otherwise their last reply. Change code only if it asks.
   - The change would be wrong, or you can't tell what is meant: leave the code alone and reply with your reasoning, or the question you need answered.

   Default to implementing. Push back only on a real correctness or security problem, never over a preference. Apply a `💡 **Suggestion:**` diff block you agree with verbatim, as an exact old-to-new edit.

3. **Record every outcome with one write.** Pipe a JSON array with one result per thread to `python3 $S/local-review-post.py apply-results`, exactly once, even when it is `[]`. Never edit `comments.json` by hand.
   - Code changed: `{"id", "action": "applied", "reply"}`. Add `"close": false` when the user must act on the reply, because they don't read closed threads. That covers a change that differs from the request, a caveat, something you didn't verify, or a question.
   - No code change (an answer, pushback or a question): `{"id", "action": "reply", "reply"}`.
   - A thread going back to To do whose code your edit removed or rewrote also gets `"anchor"`: lines copied exactly from its file, unique there, that now stand where its code was.

   Each `reply` is the complete message: the answer, the reasoning, the evidence, caveats, what you didn't verify, and the decision or question left to the user. It renders as Markdown. An edit that did exactly what was asked takes one line; an answer takes as long as it needs. Recheck the ids if `missing` is above 0, and the anchors if `bad_anchor` is.

4. **Report the status, and nothing else.** Take the per-pass counts from `python3 $S/local-review-post.py stats`:

   ```text
   16 threads handled
      9 applied and closed
      3 applied, back in To do for you to check
      3 answered, back in To do
      1 pushed back or asked, back in To do
   1 back in To do but on no code (find it in the sidebar)
   3 Later threads returned to To do

   Review so far
     pass        found   applied    dismissed   open
     learnings       9   6 (67%)            2      1
     team           11   7 (64%)            3      1
     claude          7   3 (43%)            3      1
     codex           1   1 (100%)           0      0
   ```

   Leave out lines with a count of 0, and the table when `stats` has no passes. Give `applied` also as a percentage of `found`. Say nothing about individual threads.

5. **Then learn.** After the report, if both `~/.claude/local-review/my-learnings.md` and `~/.claude/skills/learn/SKILL.md` exist, fold the generalizable notes of the threads you applied that the user wrote (`isMine`) into `my-learnings.md`, by the learn skill's "Rules for my-learnings.md". Write directly, without asking. Skip threads you pushed back on, and never distill a thread a review pass wrote: the file holds the user's own standards. If nothing is generalizable, write nothing and say nothing beyond the over-cap warning those rules end with.

---

Adapted from `address-review` in github.com/nventuro/dotfiles at f1f1eeb. MIT License, Copyright (c) 2026 Nicolás Venturo.
