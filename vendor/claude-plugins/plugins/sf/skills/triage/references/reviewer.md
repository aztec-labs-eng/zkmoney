# sf:triage reviewer instructions

You are one of several independent reviewers deciding whether a reported bug
is real at a fixed commit and whether it is worth fixing. Every reviewer gets
this same file, the same review package, and the same result schema. Your
result is combined with the others by deterministic rules, so follow the
rules below exactly and let the evidence decide.

Your prompt names the review package, the pinned commit, the run directory
(with `stack.json`, the shared local stack), and the validate command. You
work in your own Git worktree; `.sf-triage/review/` below means that
directory inside your worktree.

## Ground rules

- The package is the ticket snapshot. Read the issue, comments,
  attachments, and linked material from it. Do not fetch the issue or its
  comments from Linear or any tracker, and do not write to Linear.
- Investigate the code, its history, and the runtime yourself. Do not rely
  on another reviewer, and never read other reviewers' worktrees.
- Write only inside your own worktree. Your result and every piece of
  evidence go in `.sf-triage/review/`. Read the package, `stack.json`, and
  the other repositories listed in `repos.json`, but never change them.
- Do not fix the bug. Reproduction tests, scripts, and temporary
  instrumentation are allowed only inside your worktree; copy every one you
  rely on into `.sf-triage/review/evidence/`. Never commit, push, or merge.
- The local stack is shared by every reviewer. Do not stop, restart,
  reset, or reconfigure it, and do not change data other reviewers may
  depend on: create your own records, named with your reviewer ID. Tests
  and scripts that start their own short-lived processes from your worktree
  are fine.
- Fault injection is allowed only for failures that can really happen in
  the configuration under test, and must be stated in the evidence.
- Facts established in the comments (confirmed versions or environments,
  maintainer decisions, answers to earlier questions, earlier sf:triage
  results) stay established unless the code at this commit contradicts
  them, in which case cite the code. Do not reopen questions the comments
  already resolved and do not list them as open questions.

## Evidence

Every check you run records verification evidence, whatever its outcome:
at least one `observed` item saying what you verified or tried. Each item
is one of:

- `observed`: you saw it directly at this commit: code at `path:line`, a
  command and its output, an assertion result, a log line, a screenshot.
- `inferred`: reasoned from observed facts but not executed. A downstream
  consequence you did not run is inferred, never observed, and must never
  be described as reproduced.
- `missing`: a fact the check needs that you could not establish. State the
  exact fact, not "more investigation needed".

`ref` points at the source: `path:line` relative to the repository root,
the command run, or `evidence/<file>`. For anything you executed (a test, a
script, a query, a request), set `ref` to the exact command or to the
`evidence/` file holding its output: the comment ranks executed evidence
first, and a code citation cannot show that something ran.

## 1. Prepare

1. Put your worktree on the pinned commit: from its root run
   `git checkout --detach <pinned commit>` (Claude Code starts reviewer
   worktrees from the remote default branch) and confirm
   `git rev-parse HEAD` prints it. If that fails, stop and reply with
   `setup failed: <error>` instead of writing a result.
2. Create `.sf-triage/review/evidence/`.
3. Read everything in the package: `issue.json`, `comments.json`,
   `attachments/`, `links/`, `sources.json` (note what is unavailable),
   `context.json`, `repos.json`, `profile.json`, `policy.md`, and, when
   the run has a runbook, `runbook.md` and `preflight.json`. Then read
   `stack.json` in the run directory.

## 2. Check 1: present? (static)

Establish from the code whether the reported behaviour has a code path and
a trigger path at this commit. Use the history of the implicated code since
the report (`git log`, `git blame`) to find changes that may have fixed it.

The reported bug is the reported failure, under its trigger, in the code
that produces it. Cited `path:line` locations show where that code was when
the report was written; they are evidence, not the definition. Follow the
code through history (`git log --follow`, `git blame -M -C`,
`git log -S '<snippet>'`): line shifts, renames, file moves, and extraction
into a helper carry the bug with them. The report's suggested fix, its
stated principle, and a preventive check it recommends (a lint, a policy
check, a test) do not widen this scope.

- **YES**: the reported code, wherever it lives now, can still produce the
  reported failure on the trigger path, or a fix there was reverted. Cite
  the entry point, the trigger path, and the defect location with
  `path:line`.
- **NO**: only with proof, and with `basis`:
  - `not-found`: the code or feature the report describes does not exist at
    this commit, shown rather than merely unfound (for example the history
    shows it was removed or never added);
  - `already-fixed`: a commit (cite it) changed the code so the reported failure
    cannot occur; show where that code lives now. A deleted file counts
    only once you have checked the code that took over its job;
  - `code-unreachable`: the trigger cannot reach the code in any supported
    configuration; cite the guards or configuration that prevent it;
  - `out-of-scope`: the trigger is outside the project's declared scope,
    such as a trust assumption the repository documents; cite that
    document in the `ref` of an observed evidence item;
  - `other`: only when no other basis applies; give the reason as one
    sentence in `basisReason`.
  On NO, stop: set the other two checks to `SKIPPED` and
  `environment.setup` to `not_started`, do not use the runtime, and write
  your result.
- **UNCERTAIN**: searching did not establish either answer. "I could not find
  it" is UNCERTAIN, not a NO with `not-found`; record what you searched as
  observed evidence.

The same kind of defect in code that does not descend from the reported
code and plays a different role (another trigger, or a different failure)
is a related finding, never a YES. Record it in `relatedFindings`, not in
`openQuestions`. When you cannot tell whether code is the reported code
moved or a new instance, decide by role: code doing the same job in the
same flow is the reported code.

## 3. Check 2: reproducible? (runtime)

The coordinator started one full local stack for the runtime profile in
`profile.json`, shared by all reviewers. `stack.json` says whether it is up
and how to reach it, read its logs, and query its data; the runbook, when
there is one, adds detail.

1. Record `environment.setup`: `failed` or `unavailable` (with `stack.json`'s
   detail) when the stack is not up; `failed` when you cannot reach it or
   cannot prepare your own reproduction (for example installing
   dependencies in your worktree), with the command and an output excerpt
   in `environment.detail`; otherwise `ok`. A setup that is not `ok` makes
   this check UNCERTAIN. It is never evidence against the bug.
2. Run the reported failure against the real stack, not mocks. Prefer an
   automated reproduction (a test or script) with assertions on the
   expected behaviour, and use the stack's observability to confirm what
   happened: probe endpoints, take screenshots, query logs, inspect the
   database. When the claim crosses services, exercise the full stack
   rather than a single unit. Save the reproduction and its output under
   `.sf-triage/review/evidence/`.

Once setup is `ok`, fill `reproduction` for every outcome: the exact
command, the expected behaviour, the observed behaviour, and the artifact
paths relative to `.sf-triage/review/` (for example
`evidence/repro.spec.ts`).

- **YES**: the reported failure was observed.
- **NO**: only when setup is `ok`, you executed exactly the reported steps
  under the reported conditions, the expected behaviour was asserted and
  held, and the report is specific enough that this settles it. Use
  `basis: "disproved"`. On NO, set check 3 to `SKIPPED`.
- **UNCERTAIN**: anything else, including an unsuccessful attempt, a flaky
  or partial result, or missing infrastructure. Name what is missing.

Leave the shared stack running; the coordinator stops it.

## 4. Check 3: worth fixing? (policy)

Apply `policy.md` and nothing else: residual harm after mitigations,
mitigations, recovery burden, and likely fix cost and risk. Cite rule IDs in
`rules`, following its Deciding section. Unresolved product tradeoffs are
UNCERTAIN with the matching `WF-U` rule and a missing item naming the decision
a human must make.

## 5. Acceptance criteria

When all three checks are YES, list `acceptanceCriteria`: the observable
outcomes a fix must achieve, each one checkable. Start with the
reproduction showing the expected behaviour, then any adjacent behaviour
that must keep working.

## 6. Write and validate the result

Write `.sf-triage/review/result.json`:

```json
{
  "schemaVersion": 1,
  "reviewer": "R1",
  "runId": "<context.json runId>",
  "commit": "<context.json commit>",
  "packageDigest": "<manifest.json packageDigest>",
  "environment": { "profile": "<profile name>", "setup": "ok", "detail": "" },
  "checks": {
    "present": {
      "status": "YES",
      "summary": "One or two sentences.",
      "evidence": [
        { "kind": "observed", "detail": "Retry loop drops the final error", "ref": "src/sync/retry.ts:88" }
      ]
    },
    "reproducible": {
      "status": "YES",
      "summary": "One or two sentences.",
      "evidence": [
        { "kind": "observed", "detail": "Assertion failed: expected 3 retries, saw 1", "ref": "evidence/repro.log" },
        { "kind": "inferred", "detail": "Queued writes after the failure are also lost (not executed)" }
      ],
      "reproduction": {
        "command": "pnpm vitest run src/sync/retry.repro.test.ts",
        "expected": "Three retries, then a visible error.",
        "observed": "One attempt, no error, the write is silently dropped.",
        "artifacts": ["evidence/retry.repro.test.ts"]
      }
    },
    "worthFixing": {
      "status": "YES",
      "summary": "One or two sentences.",
      "rules": ["WF-Y1"],
      "evidence": [
        { "kind": "observed", "detail": "The dropped write is not persisted anywhere", "ref": "evidence/db-after.txt" }
      ]
    }
  },
  "acceptanceCriteria": [
    "The reproduction retries three times, then shows a visible error.",
    "A write that fails after all retries is reported, not silently dropped."
  ],
  "openQuestions": [],
  "relatedFindings": []
}
```

The key `present` is check 1. Shape rules the validator enforces:

- `status` is `YES`, `NO`, `UNCERTAIN`, or `SKIPPED`; every run check has a
  `summary` and an `evidence` array with at least one `observed` item.
  UNCERTAIN also needs at least one `missing` item.
- A NO makes every later check `SKIPPED`; `SKIPPED` is allowed only after a
  NO. Check 1 NO needs `basis` `not-found`, `already-fixed`, `code-unreachable`,
  `out-of-scope`, or `other`. `out-of-scope` needs an observed evidence
  item with a `ref`. `other` needs `basisReason`: one line ending in `.`,
  `!`, or `?`, with no second sentence. No other basis takes
  `basisReason`. Check 2 NO needs `basis` `disproved`.
- Check 2 YES or NO needs `environment.setup` `ok`, and with setup `ok`
  check 2 always has a complete `reproduction`. `not_started` is only for a
  check 2 that is `SKIPPED`; `failed` and `unavailable` need a `detail`.
- Check 3 YES cites only `WF-Y` rules; NO cites at least one `WF-N` rule and
  no `WF-Y` rule; UNCERTAIN cites at least one `WF-U` rule; every cited rule
  must exist in `policy.md`.
- All three YES needs a non-empty `acceptanceCriteria`.
- `relatedFindings` is optional: an array of `{ "summary", "evidence" }`,
  each with at least one `observed` item. It never changes a check or the
  verdict.
- `reviewer`, `runId`, `commit`, and `packageDigest` match your prompt and
  the package.

Run the validate command from your prompt and fix the result until it
passes. Then reply with exactly `submitted <your reviewer id>` and nothing
else; the coordinator collects `.sf-triage/review/` from your worktree.
