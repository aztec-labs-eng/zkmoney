---
name: merge-requirements
description: This skill should be used when the user asks to "install merge requirements", "add the merge requirements check", "block merging until the requirements are met", "check the merge requirements", or "update the PR's merge requirements", when an sf workflow writes or updates a PR description, and when the user runs /sf:merge-requirements. Keeps a PR's must-fix items as a "Required before merging" list of checkboxes, the first section of its description, and installs a dependency-free CI script that fails a required status check while an item is open. Install and sync are report-only unless --apply is passed. Not for review notes or suggestions, which belong elsewhere in the description.
argument-hint: "[install | check [PR] | sync [PR]] [--apply]"
---

# Merge requirements

A PR description may open with a short list of things a human must
resolve before the PR merges. A CI check fails while any item is open, so a
required status check holds the merge until they are done.

Below, `merge-requirements.mjs` means
`node "${CLAUDE_PLUGIN_ROOT}/skills/merge-requirements/scripts/merge-requirements.mjs"`.
It runs on Node 18+ with no dependencies; the copy installed in a
repository is the same file.

Parse `$ARGUMENTS`: the mode (`install`, `check`, or `sync`; default
`check`), an optional PR number or URL (default: the current branch's PR),
and `--apply`. Without `--apply`, change no file and no PR.

## The requirements

### What qualifies

Only items that must be done before merging, and that a reviewer could
otherwise miss:

- placeholder or proposed copy, values, or assets awaiting sign-off, marked
  in the code;
- temporary code that must not ship: a debug flag, a hardcoded test
  endpoint, a test the PR skips;
- a PR, deploy, migration, or setting that must land first;
- a decision only a person can make that the change assumes.

Things worth a reviewer's look (risky areas, testing notes, open questions
that do not block the merge) go in the description's other sections, not
here. When nothing qualifies, leave the section out entirely.

### Format

The very first section of the description, between the two marker lines:

```markdown
<!-- merge-requirements:start -->
## Required before merging

- [ ] Approve the proposed copy in `src/copy.ts`, then delete its `// Proposed copy` comment. <!-- resolved-when: absent "Proposed copy" in src/copy.ts -->
- [ ] Merge #123 first.
<!-- merge-requirements:end -->
```

Each item is one line: an imperative that says what to do and where. Give
an item a condition whenever its resolution shows in the files, so the
check resolves it from whoever's push resolves it:

- `absent "<text>"` holds when no tracked file contains `<text>`;
  `absent "<text>" in <pathspec>...` limits that to the git pathspecs
  named. Each pathspec must match a tracked file, or the item stays open
  with an error. `<text>` is a literal string with no `"`.

The condition alone decides a conditioned item: CI ticks or unticks its box
to match, and ticking it by hand does not resolve it. An item with no
condition is resolved when a person ticks its box. To drop an item that no
longer applies, a person deletes its line.

## Install

Installs the check in the current repository: the script at
`.github/scripts/merge-requirements.mjs` and the workflow from
`templates/merge-requirements.yml` at `.github/workflows/merge-requirements.yml`.

1. Read the repository's instructions and its existing workflows. The
   template is for GitHub Actions; on another CI, report that the script
   runs anywhere with `check --body-file <file>` and stop. Follow the
   repository's conventions: where its CI scripts live (change the path and
   the workflow's `run` line together), how it pins actions (reuse the
   `actions/checkout` pin its other workflows use), and any rule for
   protected paths or new workflows.
2. If either file exists, compare it with the plugin's copy and report the
   difference. With `--apply`, replace a differing script; never overwrite
   an existing workflow, only report its difference.
3. Without `--apply`, report the two paths and the workflow as it would be
   written, and stop. With `--apply`, write them, then run the installed
   script once against a sample body (`check --body-file`) to show it works.
   Do not commit, push, or open a PR unless the user asked.
4. Tell the user the two steps only they can take, and never take them
   yourself:
   - make the `Merge requirements` job a required status check in the default
     branch's protection rule or ruleset;
   - protect both files with CODEOWNERS, since a PR runs its own copy of the
     workflow and script.

## Check

Read-only. Fetch the PR's body and head with
`gh pr view <PR> --json body,headRefOid`, write the body to a temp file,
and run `merge-requirements.mjs check --body-file <file> --repo .`. Conditions
are evaluated against the local checkout; if `HEAD` is not the PR's head
commit, say so. Report the script's output.

## Sync

Brings the requirements up to date with the PR's current head. Each sf
workflow that writes a PR description does this each time it pushes to a
PR or resumes work on one; the CI check does the deterministic part on
every push by anyone.

1. Fetch the body as in Check and run
   `merge-requirements.mjs sync --body-file <file> --repo .`. It prints the body
   with each conditioned item's box set from its condition on stdout, and
   the report on stderr.
2. For each item with no condition, tick it only when the PR or its
   conversation shows it done: the commit that does it is on the PR, or the
   person it waits on recorded the decision. Never tick a decision on a
   person's behalf.
3. Read the PR's diff (`gh pr diff <PR>`) for anything new that belongs in
   the section, and add it with a condition where one fits. Create the
   section, first in the description, if the PR has none; never remove an
   item a person added.
4. Without `--apply`, show the changed lines and stop. With `--apply`,
   update the description with `gh pr edit <PR> --body-file <file>`.
