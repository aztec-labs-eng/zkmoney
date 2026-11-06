---
name: triage
description: Triage a Linear bug report when the user runs /sf:triage. Captures the issue, comments, attachments, and linked material into a read-only review bundle at the checked-out commit, brings up the full local stack once with /run, runs N independent reviewer sub-agents (default 3) in their own worktrees, decides ACCEPT, REJECT, or UNCERTAIN with deterministic rules, and publishes one comment plus the matching status and labels to Linear. With --dry-run, Linear stays read-only and the result is only reported in the session. Triage only; with --fix it hands an accepted bug to sf:bugfix. Not for feature requests, general fix requests, or code review.
argument-hint: "[issue ID or Linear URL] [--reviewers N] [--fix | --dry-run] [--no-runbook]"
disable-model-invocation: true
---

# Triage a Linear bug

Independent reviewers establish whether a Linear bug is real and worth
fixing; you, the coordinator, publish one deterministic verdict. You capture
the evidence, start the stack, launch the reviewers, run the helpers, and are
the only one who writes to Linear. You do not investigate or fix the bug
yourself, and you never let your own view replace the reviewers' evidence or
the helpers' rules.

Below, `triage.js` means
`node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js"`. Every
command prints JSON; `ok: false` carries the reason. Exit code 3 means a
precondition failed: stop.

## Dry run

With `--dry-run`, Linear is read-only for the whole run. Use only the
integration's read tools (fetching the issue, comments, attachments,
statuses, and labels) and never one that creates, updates, or deletes
anything: no comment, label, status, field, attachment, or relation
change, not even to correct a mistake. With `LINEAR_API_KEY`, `fetch` and
`linear-plan` only read, and `publish` refuses a dry run. Everything else
runs as usual, including the stack and the reviewers; step 8 ends after the
plan, and the
findings, verdict, evidence, and the comment a real run would post are
reported in this session only.

## Inputs: fail fast, change nothing

Steps 1 to 4 can end the run. On any of these exits, give one concise
reason and stop: start no stack, launch no reviewers, assign no verdict, and
make no Linear change, not even a comment.

### 1. Invoke

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" args <<'SF_TRIAGE_ARGS'
$ARGUMENTS
SF_TRIAGE_ARGS
```

A usage error (exit 2), such as `--reviewers` that is not a positive
integer, or `--fix` together with `--dry-run`, is relayed verbatim. The
result gives `issue`, `reviewers` (default 3), `fix` (true only for a
literal `--fix`; never infer it from prose such as "and fix it"),
`dryRun` (true only for a literal `--dry-run`), `noRunbook` (true only
for a literal `--no-runbook`), and `linearApi` (true when `LINEAR_API_KEY`
is set). Never read or print the key yourself; `linearApi` is all the run
needs to know.

Stop if any is missing: a Git repository, Node 18+, Linear access (a
personal API key from the issue's Linear workspace in the `LINEAR_API_KEY`
environment variable, or else a Linear integration in the session), and the
ability to launch sub-agents. Never simulate independent reviewers inside
one context.

### 2. Locate the issue

With no issue in the arguments, use one only if the invocation context
identifies exactly one: the conversation names a single Linear issue, or the
current branch name contains a single issue identifier. Otherwise stop: "No
Linear issue given and none is unambiguous in this context." Never guess.

With `linearApi: false`, fetch the issue with its relations through the
Linear integration; not found or not accessible: say so and stop. With
`linearApi: true`, `triage.js fetch` in step 3 does this and exits 3 when
the issue is missing or the key is rejected or malformed.

### 3. Capture the review bundle

Deterministic, then read-only.

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" init --issue <ID> --reviewers <N> [--runbook <path> | --no-runbook] [--dry-run]
```

Pass `--dry-run` exactly when `dryRun` is true and `--no-runbook` exactly
when `noRunbook` is true; the run records both. `init` reports the same
`linearApi`, which selects the API path below and in step 8.

`init` records the exact commit, the checked-out `HEAD`, and never fetches,
switches, or checks out anything. It stops when the working tree has
uncommitted changes (tracked or untracked) and, unless `--no-runbook` is
passed, when no committed `triage-runbook.md` exists; relay its message,
including the template path and the `--no-runbook` option. Never add
`--no-runbook` yourself. Pass `--runbook` when the project's `CLAUDE.md` or
`AGENTS.md` names the runbook's path.

Without a runbook (`--no-runbook`), write `package/profile.json` as
`{"name": "run", "reason": "no runbook; /run decides how to start the full local stack"}`,
record no other repositories, and skip `preflight.json`. With one, read
`package/runbook.md`. Then:

- Choose the runtime profile explicitly: the one whose "Use when" covers the
  full reported path. Write `package/profile.json` as
  `{"name": "<profile>", "reason": "<why>"}`.
- For every other repository the runbook lists with a local checkout:
  `triage.js repos --run <runDir> --repo <name>=<path>`. It refuses dirty
  checkouts (stop) and records their `HEAD`.

Write the sources into `<runDir>/package/` verbatim. Never paraphrase,
summarize, trim, or reorder source content; reviewers must see what you saw.

**With `linearApi: true`**, the helper captures what Linear holds straight
from its API, so none of it passes through you:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" fetch --run <runDir> --issue <ID>
```

It writes `issue.json` (with relations and attachments), `comments.json`
(every page, oldest first), `attachments/` (the Linear-hosted files in the
attachments, description, and comments, downloaded at once), and
`links/issue-<ID>.json` for related, duplicate, parent, and mentioned
issues, and lists each in `sources.json`. Exit 3 means the issue was not
found or the key was rejected or malformed: say so and stop. External links it cannot
capture (pull requests, documents, other URLs) are `pending` in
`sources.json`: capture each under `links/` as below and set its entry to
`"status": "included"` with the `path`, or `"status": "unavailable"` with a
`reason`. `seal` refuses while any entry is pending.

**With `linearApi: false`**, capture through the Linear integration:

- `issue.json`: the issue as the Linear integration returned it, with title,
  description, relations, and attachment metadata.
- `comments.json`: every comment, all pages, oldest first, as returned
  (authors, timestamps, parent IDs, attachments).
- `attachments/`: each issue attachment and each file or image embedded in
  the description or comments, downloaded as `<n>-<original name>`.
  Download right after listing: Linear's signed URLs expire after five
  minutes, so list again to refresh them.
- Related, duplicate, and parent issues: the integration's output as
  `links/issue-<ID>.json`.
- `sources.json`: one entry per linked item:
  `{"ref": "<url or ID>", "kind": "attachment|pr|issue|document|url", "status": "included", "path": "<path in package>"}`,
  or `"status": "unavailable"` with a `reason` (no access, expired, not
  found, tool missing). List links only (URLs, attachments, pull requests,
  issues), never code references such as file paths or symbols named in
  the text. Gaps are flagged, never silently dropped.

**Either way:**

- `links/`: other material the issue or comments link to that bears on the
  reported behaviour. Pull requests: `gh pr view <url> --json
  number,title,body,state,mergedAt,mergeCommit,baseRefName,headRefName,url,commits,files,comments,reviews`
  into `links/pr-<n>.json` and `gh pr diff <url>` into `links/pr-<n>.diff`.
  Specs, design decisions, and documents: their content as fetched.
- `preflight.json` (only with a runbook): run its capability checks once
  and record `[{"check", "command", "exitCode", "output"}]` with the output
  tail.

Earlier sf:triage comments on the issue are part of `comments.json` like
any other comment. Then seal:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" seal --run <runDir>
```

### 4. Validate

Assess the sealed bundle, the issue together with every comment,
attachment, and linked source:

- A real bug? A feature request, chore, question, or task (judged from its
  labels, type, and content): say what it is and stop.
- Clear enough to test? The report must name a trigger (what was done, or
  under which conditions) and a failure (an error, a wrong result, missing
  behaviour). If the bundle leaves either unknowable, say which and stop.
- N a positive integer? Step 1 already enforced it.

The run directory stays as the local record of the exit; nothing else
changes.

## Spawn (coordinator): stack up, then a worktree per reviewer

### 5. Start the full local stack

Bring up the full local stack once, shared by every reviewer, so they can
probe, screenshot, and query logs against a real stack rather than mocks.
In Claude Code, invoke the `run` skill with arguments asking it to start
the full local stack for profile `<profile>` from this checkout, following
the runbook's Stack section (without a runbook, `/run` works out how to
start the project itself), to leave it running, and to report how to reach
it, read its logs, query its data, and stop it.

Write what it reports to `<runDir>/stack.json`:

```json
{
  "status": "ok",
  "profile": "<profile>",
  "detail": "",
  "access": "<URLs, ports, test accounts>",
  "observability": "<how to read logs, query data, take screenshots>",
  "stop": "<how to stop it>"
}
```

If the stack does not come up, record `"status": "failed"` (or
`"unavailable"` when a required capability is missing) with the error in
`detail`, and continue: reviewers can still settle check 1 statically, and
they report reproduction as UNCERTAIN.

### 6. Spawn N reviewer sub-agents

Launch N sub-agents (general-purpose, inheriting your model) with the Agent
tool and `isolation: "worktree"`, so each works in its own new worktree,
all in a single message so they run in parallel. Every reviewer gets this
prompt, with only `<RN>` differing:

```text
You are independent triage reviewer <RN> for Linear issue <ID>.
Verify whether the reported bug exists, try to reproduce it, and collect verification evidence whatever the outcome.
Read <packageDir>/reviewer.md completely and follow it exactly. It defines your setup, the three checks, the evidence rules, and the result schema.
Review package (frozen ticket snapshot; never refetch the issue): <packageDir>
Pinned commit: <commit>. Run directory, with the shared local stack in stack.json: <runDir>
Write your result and evidence only under .sf-triage/review/ in your own worktree.
Validate with: node <absolute path of triage.js> validate --run <runDir> --reviewer <RN> --result .sf-triage/review/result.json
When the result validates, reply with exactly: submitted <RN>
```

Until every reviewer has returned, keep their work independent and hidden:
open no reviewer's files, pass nothing from one reviewer to another, and
tell the user only how many have submitted. Each Agent result gives the
reviewer's worktree path and branch; keep them for step 7.

If a reviewer errors, stalls, or replies with anything other than
`submitted <RN>`, relaunch it once with the same prompt in a new worktree.

## Review ×N (sub-agents)

Each reviewer follows `reviewer.md`: three ordered checks, each YES, NO, or
UNCERTAIN with verification evidence (a broken setup is UNCERTAIN): 1 present
(static: the reported code, followed through moves and renames, still exists
and the trigger reaches it), 2 reproducible (the real stack, with assertions
and observability), 3 worth fixing (the shared policy). An evidenced NO is a REJECT and stops that reviewer, and its
later checks are SKIPPED; not found, already fixed, code unreachable, out of scope, or
another stated reason rejects before any runtime work. The same kind of
defect found outside the reported code is a related finding, recorded beside
the checks and never part of the verdict.

## Decide & publish (coordinator)

### 7. Aggregate the N verdicts

Once all have returned, collect each reviewer's output from its worktree
into the run directory:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" collect --run <runDir> --reviewer <RN> --worktree <worktree path> --branch <branch>
```

then `triage.js validate --run <runDir> --reviewer <RN>`. For an invalid
result, send that reviewer only the validator's errors and ask it to fix
and resubmit, once (continue the same agent if possible, otherwise relaunch
it), then collect again. A result still invalid after that, or a reviewer
that left no result, counts as UNCERTAIN for its slot. A worktree that was
not on the pinned commit invalidates that reviewer's result.

Then read every result. Record material contradictions the rules cannot
see, such as reviewers observing different behaviour for the same command
or naming incompatible root causes, each as one sentence naming the
reviewers. Contradictions can only lead to UNCERTAIN; never use them to
steer toward ACCEPT or REJECT, and never edit a reviewer's result.

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" aggregate --run <runDir> [--contradiction "<sentence>" ...]
```

`aggregate` refuses to run if the package changed after sealing; in that
case stop and report it without touching Linear. Otherwise it writes
`aggregate.json` and the rendered `comment.md` from
`templates/<verdict>.md`, or `templates/reject-static.md` when every reviewer
rejected on check 1 and so no reproduction ran. The comment's evidence is
ranked: what reviewers executed first, then code citations, taking
reviewers in turn. It is a deterministic helper, not a vote:

- Reviewer: any evidenced NO is REJECT; all three YES is ACCEPT; anything
  else is UNCERTAIN.
- Overall: all ACCEPT is ACCEPT (real, reproduced, and worth fixing); all
  REJECT is REJECT (not found, already fixed, code unreachable, out of scope,
  another stated reason, disproved, or not worth fixing); anything else,
  including a check with YES from one reviewer and NO from another or a
  recorded contradiction, is UNCERTAIN with the precise open questions.

### 8. Publish to Linear

Only you write to Linear, and every write is idempotent. In a dry run you
write nothing to it.

**With `linearApi: true`:**

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" linear-plan --run <runDir>
```

It reads the issue's state through the API (read-only), saves it as
`linear-state.json`, and writes `linear-plan.json`. If the plan says
`dryRun: true`, stop here and go to step 9. Otherwise:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" publish --run <runDir>
```

It re-reads the state and re-plans right before applying, so a rerun
applies only what is still missing. It posts or updates the comment, reads
the comments back and continues only if this run's footer is there, then
applies the labels, then moves the status. Its requests carry only the
comment body, label IDs, and the state ID, and it writes `publish.json`.
Exit 3 is a refusal (dry run, no or malformed key, no plan); exit 1 is a
failed step, recorded in `publish.json`: report it exactly.

**With `linearApi: false`**, build `<runDir>/linear-state.json` from narrow
reads, never a full issue read:

- the issue: `get_issue` with `fields: ["status", "statusType", "labels", "teamId"]`;
- its comments: `list_comments`, every page (the bodies are needed to find a
  comment from this run);
- the team's statuses (`list_issue_statuses`) and labels
  (`list_issue_labels`).

```json
{
  "issue": { "id": "<ID>", "status": { "name": "Triage", "type": "triage" }, "labels": ["Bug"] },
  "comments": [{ "id": "<comment id>", "body": "<body>" }],
  "teamStates": [{ "id": "<state id>", "name": "Todo", "type": "unstarted", "position": 1 }],
  "teamLabels": ["Bug"]
}
```

Then:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" linear-plan --run <runDir> --state <runDir>/linear-state.json
```

If the plan says `dryRun: true`, stop here: apply none of it and write no
`publish.json`. Go to step 9.

Otherwise, apply `linear-plan.json` in this order, with `comment.md` as the body:

1. `comment`: `create` posts a new comment on the issue with `save_comment`;
   `update` saves the body to the given comment ID; `none` changes nothing.
   Confirm the run footer (`sf:triage run <runId>`) in the body
   `save_comment` returns (for `none`, in `linear-state.json`) rather than
   listing the comments again. If it is not there, stop: no label or status
   change.
2. `labels` and `state`: create each name in `labels.create` as a team label,
   then make one `save_issue` call with `addLabels`, `removeLabels`, and
   `state` from the plan, leaving out the empty ones and skipping the call
   when nothing is left, so the issue is echoed back once. Touch no other
   label or field.

What each verdict does, all decided by the plan:

- ACCEPT: moves to Todo with the validated findings, the reproduction, and
  the acceptance criteria in the comment. A fix starts only with `--fix`.
- REJECT: moves to Canceled and applies the label for each reason
  (`not-found`, `already-fixed`, `code-unreachable`, `out-of-scope`,
  `rejected-other`, `disproven`, `not-worth-fixing`); the
  comment gives the reason and the evidence. When every reviewer rejected
  on check 1, its Verification section shows what they executed and the
  fix commits they cited instead of a reproduction.
- UNCERTAIN: keeps the issue open in its status, applies `needs-human`, and
  the comment names the exact missing fact or policy decision that would
  settle it.

Status moves only from a Triage state. Never set priority, assignee, or
estimate, and never edit the description. With `linearApi: false`, re-read
the issue with `get_issue` and `fields: ["status", "labels"]`, then write
`<runDir>/publish.json` with the comment ID and URL, labels added and
removed, status before and after, and any step that failed with its error.
Report a partial failure exactly; never claim an update that did not
happen.

### 9. Clean up and report

Stop the stack with the `stop` recorded in `stack.json`, then remove the
reviewer worktrees:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" cleanup --run <runDir>
```

It removes only the reviewer worktrees this run collected from, and their
branches when no commit would be lost. The run directory keeps the bundle,
stack record, results, evidence, and Linear records. Report to the user,
leading with the verdict: the check matrix, the decisive evidence, the
reproduction command, the open question for UNCERTAIN, any related findings
as candidates for separate tickets, the Linear actions actually completed,
the comment link, and the run directory.

In a dry run, say first that it was a dry run and Linear was not changed.
Then give the same report, followed by the full text of `comment.md` and
the planned Linear actions from `linear-plan.json` (comment, labels,
status) as what a real run would do.

If the bundle contains a human decision that resolves an earlier UNCERTAIN
policy question, propose the matching Adjudications entry for the plugin's
`references/worth-fixing-policy.md` and a case for `evals/adjudicated.json`.
Do not edit the installed plugin.

### 10. Fix (only with `--fix`)

Only when the verdict is ACCEPT and the comment was published:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/triage/scripts/triage.js" handoff --run <runDir> --comment-url <comment URL>
```

then invoke `sf:bugfix <ID> --handoff <handoff path>`. The fix is separate
from triage: it never changes the triage comment or verdict. For REJECT or
UNCERTAIN, or if publishing failed, say that no fix was started and why. A
dry run never fixes: `--fix` with `--dry-run` is a usage error, and
`handoff` refuses a dry run.

## Skill references

In Claude Code, invoke `run` and `sf:bugfix` with the Skill tool. In other
agents: start the stack by following the runbook's Stack section yourself
(without a runbook, record the stack as `unavailable`);
if sub-agents have no worktree isolation, create each reviewer's worktree
with `git worktree add --detach <runDir>/worktrees/<RN> <commit>`, name it
in the prompt, and collect from it without `--branch`; read
`../bugfix/SKILL.md` and follow it.
