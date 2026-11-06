# Triage runbook

<!--
Template for the consuming repository's triage-runbook.md, used by
/sf:triage. Commit the file: triage reads it from the checked-out commit, so
every run records the exact version it used. Replace every <placeholder>,
delete sections that do not apply, and keep commands copy-pasteable.

Triage brings up one full local stack per run from the user's checkout at the
pinned commit, with Claude Code's /run skill following the Stack section
below, and every reviewer probes that same stack from its own worktree.
Reviewers never stop, restart, or reconfigure it, so access commands must work
from any directory.
-->

## Repositories

| Name | Role | Local checkout | Notes |
| :--- | :--- | :------------- | :---- |
| <app> | primary (this repository) | . | |
| <api> | <backend the app calls> | <../api> | triage uses its checked-out commit and refuses a dirty tree |

## Profiles

### <full-stack>

- Use when: <the report involves the UI, the API, and the database together>
- Services: <web, api, postgres>
- Configuration: <production-like settings, seed data>

### <unit>

- Use when: <the report is confined to a library with no runtime services>

## Capability checks

Commands that must all succeed before the stack starts. A failure makes
reproduction UNCERTAIN for every reviewer; it never counts against the bug.

```sh
<docker info >/dev/null>
<node --version>
<pnpm --version>
<test -n "$SOME_API_TOKEN">
```

## Stack

Per profile, from the primary checkout. `/run` follows these steps, or names
the project's own run skill if there is one. Leave the stack running until
triage stops it.

```sh
# start
<pnpm install --frozen-lockfile && docker compose -p sf-triage up -d --wait>
# ready when
<curl -fsS http://localhost:3000/health>
# stop
<docker compose -p sf-triage down -v>
```

## Access

- URLs and ports: <web http://localhost:3000, api http://localhost:4000>
- Test accounts and seed data: <how to sign in; which fixtures exist>

## Tests

Reviewers run tests from their own worktree, which starts without installed
dependencies.

- Setup in a worktree: `<pnpm install --frozen-lockfile>`
- Unit: `<pnpm test>`; one test: `<pnpm vitest run path/to/file.test.ts -t "name">`
- Integration against the running stack: `<API_URL=http://localhost:4000 pnpm test:integration>`
- Browser: `<pnpm playwright test path/to/spec.ts>`; base URL `<http://localhost:3000>`

## Feature flags

<Where flags are defined and their production defaults. Reviewers do not
change flags on the shared stack; if a report depends on a non-default flag,
add a profile that starts the stack with it.>

## Observability

- Logs: <docker compose -p sf-triage logs api>
- Traces or metrics: <how to read them locally>
- Database: <psql postgres://postgres@localhost:5432/app -c "...">
- Browser: <how to capture screenshots, console, and network logs>

## Known limitations

<What cannot be reproduced locally (third-party services, production-only
data, hardware), and what to record as missing evidence instead.>
