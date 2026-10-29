# @obsidion/ci-flake

CI runs each sandbox and E2E test unit through ci3 (`ci3/`, a submodule of aztec-labs-eng/ci3). A unit is one command: an SDK sandbox shard, a metadata-migration mode, the migration E2E specs, or one shared-stack E2E suite. ci-flake names each failed test, looks it up in the root `.test_patterns.yml`, and writes the flake report that flake triage reads.

## Run a unit

```shell
CI_FLAKE_DIR=$PWD/.ci-flake node packages/tooling/ci-flake/src/cli.mjs run \
  --unit sdk-sandbox-1 --runner vitest --timeout 1080 -- pnpm test:sandbox:parallel --shard=1/4
CI_FLAKE_DIR=$PWD/.ci-flake node packages/tooling/ci-flake/src/cli.mjs report --out .ci-flake/report.json
```

`run` pipes the unit to ci3's `parallelize`, which runs ci3's `run_test_cmd` with Redis, the test cache and Slack off. `--timeout` is ci3's limit for one attempt. Each attempt writes `units/<unit>/attempt-<n>/` under `CI_FLAKE_DIR`: the output log, the runner's JSON report and `result.json`.

An attempt names each failed test `<unit> > <repository path> > <describe titles> > <test title>`. A failure outside a test case is named `(file)`, `(run)` or `(unit)`. A test matches an entry when the entry's `regex` matches the name and its optional `error_regex` matches the failure message. If every failed test matches, the attempt prints the line that ci3's `retry: true` gate entry matches, and ci3 runs the unit once more. A Vitest retry runs only the failed files, without `--shard`.

`test` needs no environment. `test:ci3` runs units through the real ci3 and needs the ci3 submodule, yq, jq and GNU parallel.

## Flake report

`report.json`, version 1. CI uploads it with the attempt directories as the artifact `flake-report-<job>-<run attempt>`. Log paths are relative to the artifact root.

```json
{
  "schema": "obsidion.flake-report",
  "version": 1,
  "generated": "2026-10-29T12:00:00.000Z",
  "run": { "repository": "aztec-labs-eng/obsidion-wallet", "workflow": "CI", "job": "sdk-tests",
           "runId": 1, "runAttempt": 1, "event": "pull_request", "ref": "refs/pull/1/merge",
           "headRef": "feature", "sha": "…", "url": "https://github.com/…/actions/runs/1" },
  "artifact": "flake-report-sdk-sandbox-1-1",
  "units": [{ "unit": "sdk-sandbox-1", "runner": "vitest", "status": "flaked", "attempts": 2 }],
  "tests": [{
    "id": "sdk-sandbox-1 > packages/sdk/test/a.sandbox.test.ts > a > claims",
    "suite": "sdk-sandbox-1", "file": "packages/sdk/test/a.sandbox.test.ts", "name": "a > claims",
    "disposition": "flaked",
    "pattern": { "regex": "…", "owners": ["U03T2QRT1NW"], "github": ["dbanks12"], "expires": "2026-11-30" },
    "attempts": [
      { "attempt": 1, "status": "failed", "excerpt": "Timeout …", "log": "units/sdk-sandbox-1/attempt-1/output.log" },
      { "attempt": 2, "status": "passed", "excerpt": "", "log": "units/sdk-sandbox-1/attempt-2/output.log" }
    ]
  }]
}
```

`tests` lists every test that failed in an attempt, with one disposition:

- `flaked`: it matched an entry, failed, and passed when ci3 retried the unit.
- `failed`: it matched an entry and failed again, or no retry proved it passes.
- `unmatched`: it failed and no entry matched, so the unit failed without a retry.
- `tolerated`: the E2E harness accepted the failure as a known SQLite flake (`packages/e2e-harness/src/run/knownFlakes.ts`).

A unit's `status` is `passed`, `flaked`, `failed`, `tolerated`, or `missing` when no attempt finished. A unit that a job timeout kills writes no attempt. A change that removes or renames a field increments `version`.
