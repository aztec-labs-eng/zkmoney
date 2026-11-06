---
name: pr-feedback-request
description: This skill should be used when sf:pr reaches its feedback request step, and when the user asks to "add the review feedback comment" or "ask how easy the PR was to review". Also runs as /sf:pr-feedback-request. Posts, once per open GitHub PR, a comment asking its reviewers how easy the PR was to review, as checkboxes they tick in GitHub; it never edits that comment or posts a second one. Not for requesting reviewers or a review, writing the PR description (sf:pr), or reviewing the change (sf:review).
argument-hint: "[PR number or URL]"
---

# Ask reviewers how easy the PR was to review

Each open PR gets one conversation comment, ideally its first, asking its
reviewers how easy it was to review: hard, easy, or worth copying, ticked in
GitHub, with an optional reply. That tells us which descriptions and evidence
to improve and which to repeat. The comment is
`templates/feedback-request.md`; its first line is a hidden marker,
`<!-- sf:pr-feedback-request:v1 -->`, which is how the comment is found again.

It is GitHub-only, GitHub Enterprise included. For a PR on GitLab or another
forge that is not GitHub, say so and return without running the helper; a
calling skill carries on.

Otherwise run the helper, with the PR number or URL from `$ARGUMENTS`, or
with nothing for the current branch's PR:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/pr-feedback-request/scripts/feedback-request.mjs" [<PR>]
```

It posts the comment, on draft and ready PRs alike, only when no comment on
the PR holds the marker, and leaves closed and merged PRs alone. It prints
JSON:

- **`ok: true`**: report `summary`; `action` is `posted`, `exists`, or
  `skipped`.
- **`ok: false`, or no JSON**: report `error`, or the command's output.

Once posted, the comment belongs to the reviewers. Never edit, reset, or
delete it or its replies, and never post it any other way than through the
helper, which is the only thing that checks for an existing one. A deleted
comment comes back the next time the helper runs on the PR.
