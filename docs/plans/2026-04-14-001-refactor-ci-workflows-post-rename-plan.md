---
title: "refactor: Update CI workflows for post-refactor package layout and add sender-discovery + email-registry postgres coverage"
type: refactor
status: active
date: 2026-04-14
---

# refactor: Update CI workflows for post-refactor package layout and add sender-discovery + email-registry postgres coverage

## Overview

The TypeScript monorepo was refactored: `packages/aztec-contracts` was renamed to `packages/contracts`, and the core TS test surface moved into `packages/sdk`. Two Postgres-backed services — `packages/backend/sender-discovery` (new) and `packages/backend/email-registry` (existing tests never wired to CI) — have no CI coverage for their own integration tests. This plan aligns the workflows with the current layout and brings both services under CI using the same self-provisioning pattern that `ens-gateway` already uses.

Investigation confirmed that the path rename is already reflected across `.github/workflows/`, `scripts/`, and `package.json`. The only residual item is a stale job display name (`Aztec Contracts`) in `ci-sandbox.yml`. The substantive work is adding DB-backed CI for sender-discovery and email-registry.

## Problem Frame

- `ci-postgres.yml` currently runs only `ens-gateway`. It has no coverage for the new `sender-discovery` module (20+ integration tests) or for `email-registry`'s own test suite (`registryStore.test.ts`, `escrowStore.test.ts`, `emailRegistry.test.ts`) — those test files exist but are never executed in CI.
- Today, email-registry tests silently skip when Postgres is absent (`isDatabaseAvailable()` in `packages/backend/email-registry/test/setup/db.ts:136` returns false → `beforeAll` logs "Database not available" and no real assertions run). So even if someone wired `pnpm test` into CI without a DB, the tests would appear green while proving nothing.
- sender-discovery's tests at `packages/backend/sender-discovery/test/setup.ts:23` *require* the DB — they throw on connection failure. No silent-pass risk, but also no CI job to run them.
- `ci-sandbox.yml`'s `sdk-tests` job is still labelled `name: Aztec Contracts` (`.github/workflows/ci-sandbox.yml:62`). The job actually builds `packages/contracts` + `packages/sdk` and runs SDK tests; the label is misleading after the rename.
- The same `sdk-tests` job starts an `email-registry` backend process via `pnpm start &` (`.github/workflows/ci-sandbox.yml:138-148`) so downstream SDK tests (`emailRegistry.test.ts`, `emailRegistryObsidionAccount.test.ts`) can hit it over HTTP. But **no Postgres is provisioned for that email-registry process.** email-registry's `src/db/index.ts:7` creates a `pg.Pool` with lazy connection — the server boots cleanly even without a DB, but any route that touches `RegistryStore.addSubHashMapping` / `getSubHashMapping` / `hasEmailHash` (`packages/backend/email-registry/src/routes/emailRegistry.ts:28,62,108`) will fail with a connection error at first query. Current SDK tests may be hiding this latent bug behind mocking, conditional skips, or contract-level assertions that never exercise the persistence path — first real DB run will reveal.
- A repo-wide sweep confirmed zero residual `aztec-contracts` path references in `.github/`, `scripts/`, or root `package.json`. Only docs/markdown still reference the old name (out of scope).

## Requirements Trace

- **R1.** Add CI coverage that runs `packages/backend/sender-discovery` tests against a real Postgres, with schema migrations applied.
- **R2.** Add CI coverage that runs `packages/backend/email-registry`'s own test files against a real Postgres, with schema tables created.
- **R3.** Make the DB lifecycle **test-owned** in both packages (Option A): the Vitest `globalSetup` starts and tears down a Docker Postgres container. The CI workflow only runs `pnpm test` — it does not manage DB containers. This mirrors the existing `ens-gateway` pattern.
- **R4.** Provision Postgres for the `email-registry` backend process that runs as a dependency of the `sdk-tests` job in `ci-sandbox.yml`, so SDK tests exercising the persistence endpoints run against a real DB (not against an email-registry that silently 500s on every write). Option A (globalSetup) does **not** apply here — this is a raw-shell backend-as-service use case; use GitHub Actions `services:` instead.
- **R5.** Verify and, where safe, update `.github/workflows/` labels and paths to match the refactored package layout.
- **R6.** Keep all existing CI jobs green.

## Scope Boundaries

- **Not in scope:** extracting the `globalSetup.ts` pattern into a shared helper package. Three packages × a ~50-line script is not enough duplication to justify a shared dependency; DRY here would couple otherwise-independent packages. Copy-paste with per-package parameters (container name, port, DB name) is the correct trade-off.
- **Not in scope:** changing `ens-gateway`'s existing globalSetup. It already works; touching it expands blast radius for no gain.
- **Not in scope:** wiring the other commented-out backend packages (`address-registry`, `artifact-registry`) in `ci-backend.yml`. Separate work.
- **Not in scope:** updating `docs/` references to `aztec-contracts`. Doc-hygiene PR, separate.
- **Not in scope:** standalone test job for `packages/contracts`. The user's statement ("core TS logic has moved to SDK, this is where the tests are") indicates contracts no longer carries the runtime test suite.

### Deferred to Separate Tasks

- Re-enabling `address-registry` / `artifact-registry` jobs in `ci-backend.yml`: separate refactor.
- Doc-level `aztec-contracts` → `contracts` rename across `docs/` markdown: separate doc-hygiene PR.

## Context & Research

### Relevant Code and Patterns

- **Reference pattern — ens-gateway:** `packages/backend/ens-gateway/test/globalSetup.ts` and `packages/backend/ens-gateway/vitest.config.ts:10`. Container name `ens-gateway-test-db`, port 5433, DB `ens_gateway_test`, `postgres:16-alpine`, `--tmpfs /var/lib/postgresql/data`. On teardown: `docker stop && docker rm`. On startup: `docker rm -f` to clean stale containers from crashed prior runs. Waits up to 30s for `SELECT 1` to succeed before returning.
- **sender-discovery test harness:** `packages/backend/sender-discovery/test/setup.ts:17` reads `DATABASE_URL` (default `postgresql://postgres:postgres@localhost:5434/sender_discovery`). `setupTestDatabase()` at line 23 applies SQL migrations from `src/db/migrations/` (`001_create.sql`, `002_privacy.sql`). App-level pool at `packages/backend/sender-discovery/src/db/index.ts:7` reads the same env var. Dev compose: `packages/backend/sender-discovery/docker-compose.yml:11` — port 5434, DB `sender_discovery`.
- **email-registry test harness:** `packages/backend/email-registry/test/setup/db.ts:9` reads `DATABASE_URL` (default `postgresql://postgres:postgres@localhost:5433/email_registry`). `setupTestDatabase()` + `ensureTablesExist()` (creates tables via raw SQL if absent). Tables: `escrow_records`, `jwk_ids`, `sub_hash_mappings`. `cleanDatabase()` deletes all rows between tests. `isDatabaseAvailable()` returns false on connection failure — which causes `beforeAll` in each test file to set `dbAvailable = false` and skip assertions. This silent-skip behavior is **the reason adding a CI job without also guaranteeing DB presence would be worthless.** Dev compose: `packages/backend/email-registry/docker-compose.yml` — port 5433, DB `email_registry`.
- **email-registry vitest config:** `packages/backend/email-registry/vitest.config.ts` uses `setupFiles: ["./src/test/setup.ts"]` (mocking `@aztec/aztec.js` subpath exports). We must **add** a `globalSetup` field — not replace `setupFiles`. The two fields serve different roles: `setupFiles` run once per test file; `globalSetup` runs once per vitest process.
- **Port assignments across packages:** ens-gateway test DB on 5433, email-registry dev DB also on 5433 (potential collision for a developer running both suites + the email-registry dev DB simultaneously). sender-discovery dev DB on 5434. In CI, each job is a fresh runner, so there is no cross-job collision. For local dev, the plan recommends assigning each test container a **distinct** port to avoid surprise.
- **Existing ci-postgres.yml job:** already uses `actions/checkout`, `actions/setup-node@v4` with Node 22, `pnpm/action-setup@v4`, pnpm store cache, and `pnpm install --frozen-lockfile`. Foundry install is present for ens-gateway (needed for Anvil) but is not needed for the new jobs.

### Institutional Learnings

- None in `docs/solutions/` (directory does not exist).
- From CLAUDE.md — pnpm 9.14.4, Node ≥ 20.10 (CI uses Node 22), TypeScript 5.7.3, pnpm workspaces enabled. All CI jobs use `actions/setup-node@v4` with Node 22 and `pnpm/action-setup@v4`.

### External References

- GitHub Actions `ubuntu-latest` runners include Docker Engine pre-installed — `docker run` Just Works in a step without any `services:` block or special setup.

## Key Technical Decisions

- **Option A for both packages: test-owned DB lifecycle via Vitest `globalSetup`.** Reasons:
  - Symmetry with `ens-gateway`, which works and is familiar to the team.
  - `pnpm test` is self-contained locally — no separate `pnpm db:up` step to remember.
  - CI workflow stays trivial: checkout → install deps → `pnpm test`. No `services:` block, no port mapping config in yaml, no health-check options.
  - The test harness already has the pieces (`isDatabaseAvailable`, `setupTestDatabase`, migrations) — adding `globalSetup.ts` is ~50 lines per package of `docker run`/teardown, copied from ens-gateway with name/port/db-name tweaks.
- **Assign test containers distinct ports to avoid local-dev collisions:**
  - ens-gateway: **5433** (unchanged)
  - email-registry test: **5435** (new — distinct from email-registry's dev compose on 5433)
  - sender-discovery test: **5436** (new — distinct from sender-discovery's dev compose on 5434)
  - In CI, each job is its own runner; ports don't matter. The distinct-port choice is purely local-dev ergonomics — a developer can run all three test suites concurrently without port collisions.
- **Container naming convention:** `<package>-test-db` — `ens-gateway-test-db` (unchanged), `email-registry-test-db`, `sender-discovery-test-db`. Easy to identify in `docker ps`; easy to clean up with `docker rm -f <name>`.
- **Distinct test DB names from dev DB names:** use `email_registry_test` and `sender_discovery_test` in tests, leaving dev DB names (`email_registry`, `sender_discovery`) untouched. This prevents accidental cross-contamination if someone points the dev app at a test DB or vice versa.
- **Do not change `setupFiles` in `email-registry/vitest.config.ts`. Add `globalSetup` alongside it.** They serve different roles and both are needed.
- **For `ci-sandbox.yml`'s `sdk-tests` job, use a GitHub Actions `services.postgres` block — not Option A / globalSetup.** This job is raw shell (`pnpm start &`), not Vitest-driven, so the globalSetup mechanism has no entry point. `services:` is native, declarative, and adds only a small yaml block. Match email-registry's expected DB URL (`localhost:5433/email_registry`) so the email-registry process connects without env-var overrides. This is the one place the plan deliberately uses Option B; it applies only to the backend-as-a-service use case, not to unit/integration test suites.
- **Container image:** `postgres:16-alpine`, matching ens-gateway and the existing docker-compose files across packages. Pulled automatically on first run; cached afterward.
- **Ephemeral storage via `--tmpfs /var/lib/postgresql/data`:** same as ens-gateway. Faster than disk, guarantees a clean DB every test run.
- **Stale-container cleanup on startup:** `docker rm -f <name> 2>/dev/null || true` — handles the case where a previous test run crashed without teardown. Matches ens-gateway.
- **30-second wait ceiling for Postgres readiness:** same as ens-gateway; Postgres typically boots in 2-5s; 30s gives plenty of margin without making a hung container wait forever.
- **Keep the stale-label fix (`Aztec Contracts` → `SDK Integration Tests`) contingent on branch-protection:** rename only if no required check is pinned to the old name.

## Open Questions

### Resolved During Planning

- *Option A or Option B for DB provisioning?* Resolved: Option A for both packages. User preference plus existing ens-gateway symmetry.
- *Should we run migrations as a pre-test step?* Resolved: no. sender-discovery's `setupTestDatabase()` and email-registry's `ensureTablesExist()` both handle schema creation inside `beforeAll`.
- *Do we need to update email-registry's existing `setupFiles` mock?* Resolved: no. Add `globalSetup` alongside; don't touch the existing mocks.
- *Any remaining `aztec-contracts` references?* Resolved: none in code/CI/scripts. Only in docs/markdown (explicitly deferred).
- *Does `ci-sandbox.yml` still need path updates?* Resolved: no — only the `Aztec Contracts` display name is stale.
- *Do we risk port collisions in CI?* Resolved: no — each job is its own runner. Distinct ports are for local-dev only.

### Deferred to Implementation

- *Does the repo have a branch-protection rule pinned to the check-name `"Aztec Contracts"`?* Check `gh api repos/<owner>/<repo>/branches/main/protection` before renaming the job `name:`. If pinned, leave it and add a `# TODO:` comment.
- *Does `email-registry`'s test suite have hidden network dependencies beyond Postgres* (e.g. Mailgun, external JWKS fetches)? A first CI run will surface this. If external-dependency tests need isolation, add a vitest `include` filter or split them out.
- *Does `pnpm db:migrate` (drizzle-kit) run non-interactively in CI?* If it prompts, the step hangs. Fall back to raw SQL application or an `ensureTablesExist()` tsx runner. Verify on first run of Unit 5.
- *Which SDK email tests were previously passing against an email-registry with no DB?* Unknown; first Unit 5 run produces a delta. Review the delta, don't suppress it.
- *How long do email-registry tests take end-to-end in CI?* Unknown until first run. If >5 min, split into parallel shards.
- *Will email-registry tests pass on first CI run, or will we hit the `isDatabaseAvailable()` silent-skip latently?* If the DB container starts but tests still report `dbAvailable = false`, the pattern has a bug. First run will reveal.

## Implementation Units

- [ ] **Unit 1: Add `test/globalSetup.ts` to sender-discovery**

**Goal:** Make `packages/backend/sender-discovery` self-provision a Postgres container when tests run, mirroring the ens-gateway pattern.

**Requirements:** R1, R3

**Dependencies:** None.

**Files:**
- Create: `packages/backend/sender-discovery/test/globalSetup.ts`
- Modify: `packages/backend/sender-discovery/vitest.config.ts`

**Approach:**
- Copy the ens-gateway globalSetup skeleton and adjust:
  - `CONTAINER_NAME = "sender-discovery-test-db"`
  - `HOST_PORT = 5436`
  - `DB_NAME = "sender_discovery_test"`
  - DB_USER / DB_PASS / image / tmpfs unchanged
- Export `setup()` and `teardown()`; both shell out to `docker` via `execSync`. On setup: `docker rm -f` first to clear stale containers, then `docker run -d --tmpfs ...`, then `waitForPostgres()`. On teardown: `docker stop && docker rm`. Both wrapped in try/catch with `console.warn` on "docker not available" so local runs without Docker fail gracefully (same pattern as ens-gateway).
- In `vitest.config.ts`, add `globalSetup: ["test/globalSetup.ts"]` to the `test` object. Preserve existing `globals`, `testTimeout`, `hookTimeout`.
- Do **not** change `test/setup.ts` (the per-file helpers). The globalSetup writes `process.env.DATABASE_URL`; existing helpers read it via their own default-or-env pattern.

**Patterns to follow:**
- `packages/backend/ens-gateway/test/globalSetup.ts` — full reference.
- `packages/backend/ens-gateway/vitest.config.ts` — `globalSetup` registration.

**Test scenarios:**
- Happy path — `pnpm test` from `packages/backend/sender-discovery/` with Docker running: container starts, migrations apply via `setupTestDatabase()`, all 20+ tests pass, container is removed on teardown.
- Edge case — previous test run crashed leaving a stale `sender-discovery-test-db` container: `setup()` cleans it up via `docker rm -f` before starting the new one.
- Error path — Docker daemon unreachable (e.g. laptop, Docker not running): `setup()` catches the exec error, logs `[globalSetup] Docker not available — skipping Postgres setup`, and the test process continues. Individual tests then fail on `setupTestDatabase()` with a clear connection error. This is acceptable — tests without a DB should fail loud, not silently pass.
- Edge case — port 5436 already bound on the host: `docker run` errors, `setup()` throws, vitest aborts with a clear message. User changes port or kills the colliding process.
- Integration — verify the container really is teardown-clean by running the suite twice in succession without manual cleanup.

**Verification:**
- `pnpm test` succeeds locally with Docker running.
- No container named `sender-discovery-test-db` remains after tests finish cleanly.
- `DATABASE_URL` is set to `postgresql://postgres:postgres@localhost:5436/sender_discovery_test` inside the test process.

- [ ] **Unit 2: Add `sender-discovery` job to `ci-postgres.yml`**

**Goal:** Run sender-discovery tests in CI via the self-contained `pnpm test` flow.

**Requirements:** R1, R5

**Dependencies:** Unit 1.

**Files:**
- Modify: `.github/workflows/ci-postgres.yml`

**Approach:**
- Add a second job `sender-discovery:` alongside `ens-gateway:`.
- Mirror the ens-gateway job's setup steps **minus** the foundry install and the l1-bridge submodule init — sender-discovery has neither dependency.
- Single test step: `cd packages/backend/sender-discovery && pnpm test`.
- No `services:` block (Docker-in-runner handles it via globalSetup).
- No explicit `DATABASE_URL` — globalSetup writes it.
- Use the same pnpm store cache as the other jobs.

**Patterns to follow:**
- The existing `ens-gateway` job in the same file.

**Test scenarios:**
- Happy path: PR push triggers both jobs (`ENS Gateway` and the new `Sender Discovery`); both end green.
- Edge case: first run on a fresh runner — `postgres:16-alpine` is pulled (~10s), then container starts; test output shows migrations applying; tests pass.
- Error path: if the sender-discovery SQL migrations are intentionally broken in a test commit, the job fails on the first test's `setupTestDatabase()` call.
- Integration: PR that touches only `packages/backend/sender-discovery/` runs this job — confirmed via Actions log that tests exercise real DB inserts/reads.

**Verification:**
- `ci-postgres.yml` shows two jobs in the Actions UI.
- Sender Discovery job takes roughly the same wall time as ens-gateway (~1–2 min overhead for Docker + deps, plus test time).
- Both jobs end green on a test PR.

- [ ] **Unit 3: Add `test/globalSetup.ts` to email-registry**

**Goal:** Make `packages/backend/email-registry` self-provision a Postgres container when its tests run.

**Requirements:** R2, R3

**Dependencies:** None.

**Files:**
- Create: `packages/backend/email-registry/test/globalSetup.ts`
- Modify: `packages/backend/email-registry/vitest.config.ts`

**Approach:**
- Same shape as Unit 1 (copy ens-gateway skeleton) with:
  - `CONTAINER_NAME = "email-registry-test-db"`
  - `HOST_PORT = 5435`
  - `DB_NAME = "email_registry_test"`
- In `vitest.config.ts`, **add** `globalSetup: ["test/globalSetup.ts"]` — do not replace `setupFiles: ["./src/test/setup.ts"]`, which handles `@aztec/aztec.js` mocks. Both fields must coexist.
- `packages/backend/email-registry/test/setup/db.ts:9` already reads `DATABASE_URL` first, defaulting to `localhost:5433/email_registry`. The globalSetup writes `DATABASE_URL=postgresql://postgres:postgres@localhost:5435/email_registry_test` before tests run, overriding the default. No changes needed to `db.ts`.
- **Do not remove the `isDatabaseAvailable()` silent-skip.** In CI, the DB will always be available (globalSetup guarantees it), so `dbAvailable` will be `true` and tests run normally. In local dev without Docker, the silent-skip remains a reasonable developer-ergonomics choice.

**Patterns to follow:**
- ens-gateway globalSetup, same as Unit 1.

**Test scenarios:**
- Happy path — `pnpm test` in `packages/backend/email-registry/`: container starts, `ensureTablesExist()` creates the three tables, all three test files run real assertions (not silent-skip).
- Edge case — stale `email-registry-test-db` container from a crashed prior run: cleaned via `docker rm -f` in `setup()`.
- Error path — after adding globalSetup, if a test accidentally points at port 5433 (the dev DB port, not the test DB port), it connects to the wrong DB. Mitigation: globalSetup explicitly sets `DATABASE_URL`, which `db.ts` reads first — so the default-to-5433 path is never taken when globalSetup ran.
- Integration — after the run, `dbAvailable` must be `true` in each test file's `beforeAll` (verify by watching test output or adding a `console.log` during development; remove before merge).

**Verification:**
- `pnpm test` in `packages/backend/email-registry/` runs all three test files (`emailRegistry.test.ts`, `escrowStore.test.ts`, `registryStore.test.ts`) with real DB assertions.
- Test output shows row counts / actual SQL effects, not "Database not available".
- Container is cleaned up after teardown.

- [ ] **Unit 4: Add `email-registry` job to `ci-postgres.yml`**

**Goal:** Run email-registry's own test suite in CI.

**Requirements:** R2, R5

**Dependencies:** Unit 3.

**Files:**
- Modify: `.github/workflows/ci-postgres.yml`

**Approach:**
- Add a third job `email-registry:` alongside `ens-gateway:` and `sender-discovery:`.
- Same shape as Unit 2: checkout → Node 22 → pnpm → pnpm store cache → install → `cd packages/backend/email-registry && pnpm test`.
- No foundry, no submodules, no services block, no extra env.
- Do **not** touch the `ci-sandbox.yml` email-registry-as-a-service step (that's a separate, existing use of email-registry and out of scope per Scope Boundaries).

**Patterns to follow:**
- The `sender-discovery` job added in Unit 2.

**Test scenarios:**
- Happy path: PR push triggers the new job; all three email-registry test files run with real DB assertions; job ends green.
- Error path: if email-registry tests had been silently passing-without-a-DB, they may now reveal latent bugs — document any failures and fix or skip with clear justification.
- Integration: confirm the Actions log shows tests writing/reading rows (not `Database not available`).

**Verification:**
- Three jobs visible in `ci-postgres.yml` Actions UI.
- email-registry job passes on a test PR.
- No "Database not available" log line in the job output.

- [ ] **Unit 5: Provision Postgres for the email-registry backend in `ci-sandbox.yml`'s `sdk-tests` job**

**Goal:** Ensure the email-registry backend process that the SDK tests depend on can actually serve persistence endpoints, by giving it a real Postgres to connect to in CI.

**Requirements:** R4, R6

**Dependencies:** None. Independent of Units 1–4 (those cover email-registry's *own* test suite; this covers email-registry *as a backend* consumed by SDK tests).

**Files:**
- Modify: `.github/workflows/ci-sandbox.yml`

**Approach:**
- Add a `services:` block to the `sdk-tests` job (the job keyed `sdk-tests:` at `ci-sandbox.yml:61`). Declare one service:
  - Image: `postgres:16-alpine`
  - Env: `POSTGRES_USER=postgres`, `POSTGRES_PASSWORD=postgres`, `POSTGRES_DB=email_registry`
  - Ports: `5433:5432` (matches the default `DATABASE_URL` in `packages/backend/email-registry/src/db/index.ts:7`)
  - Health check: `--health-cmd "pg_isready -U postgres"`, `--health-interval=5s`, `--health-timeout=3s`, `--health-retries=10`
- Before the `Start email registry backend` step (line 139), add a migration step: `cd packages/backend/email-registry && pnpm db:migrate`. The package already has a `db:migrate` script that uses drizzle-kit. This creates the tables the routes read/write.
  - Alternative if `db:migrate` in drizzle-kit expects interactive prompts: replace with a raw `psql` schema application or run the same `ensureTablesExist()` helper that tests use. Confirm at implementation time.
- The existing `Start email registry backend` step is otherwise unchanged. email-registry's `src/db/index.ts` already reads `DATABASE_URL` or defaults to `localhost:5433/email_registry`; the service block exposes Postgres on exactly that URL, so no env changes are needed on the step.
- Do **not** add this `services:` block to the `fees`, `bridge-relayer`, or `front-core` jobs — they don't start email-registry and don't need Postgres.

**Patterns to follow:**
- GitHub Actions docs for `jobs.<job_id>.services` with Postgres.
- `packages/backend/email-registry/docker-compose.yml` — confirms env values, port, and image that match local dev.

**Test scenarios:**
- Happy path: `sdk-tests` job starts; Postgres service becomes healthy; migration step creates tables; email-registry backend boots and connects successfully; SDK tests `emailRegistry.test.ts` and `emailRegistryObsidionAccount.test.ts` exercise persistence endpoints (`POST /register-email`, `GET /sub-hash-mapping`) and the mappings actually land in `sub_hash_mappings` rows. Job ends green.
- Edge case: Postgres container slow to boot (first-run image pull). `services.*.options` health-check holds the job until Postgres is ready, so no sleep-and-pray. Migration step succeeds on first attempt.
- Error path: email-registry currently boots without Postgres (lazy pool). After this change, if the DB service fails to start, the migration step fails fast — surfacing breakage before any SDK test runs.
- Integration: if any SDK email test was previously relying on an email-registry that silently 500'd writes, it now sees the real persistence path. Expect some tests to flip status (red if they were accidentally passing on absent side-effects, green if they were skipping due to upstream errors). Document any flips in the implementation PR.
- Regression: `fees`, `bridge-relayer`, `front-core` jobs continue to pass unchanged (they don't touch email-registry).

**Verification:**
- Actions log for `sdk-tests` shows Postgres service starting, health check passing, migration applying, email-registry log lines confirming successful DB queries (no `ECONNREFUSED`).
- SDK email tests produce real row counts in the Postgres container (visible via `docker exec ... psql` if manually inspected during a workflow_dispatch debug run, or inferred from route logs).
- No `"500"` response codes in the email-registry log for routes that write to the DB.

- [ ] **Unit 6: Rename stale `Aztec Contracts` job label in `ci-sandbox.yml`**

**Goal:** Align the display name with what the job actually does (builds `packages/contracts` **and** `packages/sdk`, then runs SDK integration tests).

**Requirements:** R5

**Dependencies:** None. Can land independently.

**Files:**
- Modify: `.github/workflows/ci-sandbox.yml`

**Approach:**
- Before changing anything, verify whether branch protection on `main` requires the check named `Aztec Contracts`. Check via `gh api repos/<owner>/<repo>/branches/main/protection` (or the GitHub Settings UI under Branch protection rules → Require status checks to pass).
- If no such pin exists, change the `name:` at line 62 from `Aztec Contracts` to `SDK Integration Tests`. Do **not** change the job key (`sdk-tests:`) — `needs:` references use the key, not the name.
- If pinned, leave the name and add `# TODO: Rename to "SDK Integration Tests" once branch protection is updated.` at line 62.
- No other changes. All paths inside the job already reference `packages/contracts` and `packages/sdk` correctly.

**Patterns to follow:**
- Other `name:` values in the same file (`Build Contracts`, `Fees Service`, `Bridge Relayer`, `Front Core`).

**Test scenarios:**
- Test expectation: none — display-name change, no behavior. Verification is visual (Actions UI) plus "nothing downstream broke."

**Verification:**
- Actions UI shows "SDK Integration Tests" (or retains "Aztec Contracts" with the TODO comment).
- `needs: [build-contracts]` downstream references still work (they key on `build-contracts`, not `sdk-tests`).
- No PR becomes unmergeable due to a missing required check.

- [ ] **Unit 7: Sweep for residual stale paths**

**Goal:** Confirm no `aztec-contracts` references remain in non-doc files.

**Requirements:** R5

**Dependencies:** None.

**Files:**
- Potentially modify: any non-`docs/`, non-`*.md` file containing `aztec-contracts`.

**Approach:**
- Run `grep -rn "aztec-contracts" --include='*.ts' --include='*.json' --include='*.yml' --include='*.sh' .`.
- Expected result: zero matches. If any appear, rename to `contracts` in that file.
- Do not touch markdown.

**Patterns to follow:**
- `scripts/build_contracts.sh` and `scripts/codegen.sh` already show the correct layout.

**Test scenarios:**
- Test expectation: none — verification sweep.

**Verification:**
- `grep` returns nothing.
- All CI jobs still pass.

## System-Wide Impact

- **Interaction graph:**
  - Two new test files (`globalSetup.ts`) touch only their own packages.
  - `vitest.config.ts` additions coexist with existing fields.
  - Two new CI jobs are added to `ci-postgres.yml`; no existing job is modified.
  - `ci-sandbox.yml`'s `sdk-tests` job gains a `services.postgres` block and a migration step; it retains all existing steps unchanged otherwise.
  - `ci-sandbox.yml` also gets an optional job-name rename (Unit 6).
  - `ci-backend.yml`, `ci-bridge.yml`, `ci-pxe.yml`: untouched.
- **Error propagation:** If Docker is unavailable in a runner, the globalSetup logs a warning and tests fail loudly on the first DB call. If port is bound, the globalSetup throws at startup — clear failure mode.
- **State lifecycle risks:** Each CI run uses a fresh tmpfs-backed container; no shared state between runs. Local dev: stale-container cleanup on setup handles crashed prior runs.
- **API surface parity:** No TS APIs change.
- **Integration coverage:** Both new jobs exercise the real DB — the only way to validate the schemas, migrations, and integration-level assertions. This is the whole point.
- **Unchanged invariants:** `ens-gateway` globalSetup unchanged. Per-package dev compose files unchanged (dev ports and DB names preserved). `ci-sandbox.yml`'s email-registry-as-a-service step (lines 138-145) unchanged — that's a separate integration and out of scope.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| Branch-protection rule pins `Aztec Contracts` check name. | Verify via `gh api` before renaming; leave with TODO comment if pinned. |
| `docker pull postgres:16-alpine` slow on first CI run, inflating wall time. | ~10s on GitHub runners; accept. Subsequent runs cache at the runner level. If it ever becomes an issue, switch to `actions/cache` for `~/.docker` (not currently needed). |
| email-registry tests were silently passing without a DB; enabling a real DB surfaces latent bugs. | Expected outcome, not a risk. If failures appear, fix them — this is the whole point of wiring up CI. |
| SDK email tests in `ci-sandbox.yml` may have been depending on email-registry's persistence silently failing (e.g. tests assert on 500 responses, or mock writes away). Adding Postgres there may flip their status. | Treat status flips as signal, not noise. Investigate each flipped test in the implementation PR; don't bypass the DB to preserve a green CI. |
| `pnpm db:migrate` in email-registry uses drizzle-kit which may expect interactive prompts. | Confirm at implementation time. Fallback: run `ensureTablesExist()` via a short tsx script, or apply a raw schema.sql via `psql`. |
| Stale test container survives a crashed prior local run. | `docker rm -f <name>` in globalSetup's `setup()`, mirroring ens-gateway. |
| Port collision when a dev runs multiple test suites simultaneously. | Distinct ports per package (5433 / 5435 / 5436). Collision only if another local process also binds those ports — rare. |
| Docker daemon unavailable locally. | globalSetup catches and warns; tests fail loud on first DB call rather than silently pass. |
| vitest `globalSetup` config field added but ignored due to typo. | Verified manually against ens-gateway's working config during Unit 1/3 implementation. First local run confirms. |

## Documentation / Operational Notes

- No user-facing docs change. Package-level READMEs may benefit from a short "Running tests" note referencing `pnpm test` and Docker requirement — nice-to-have, not required here.
- If downstream consumers reference CI job names, two new job names (`Sender Discovery`, `Email Registry`) will appear on every PR. Additive; no removals.

## Sources & References

- Workflow files: `.github/workflows/ci-postgres.yml`, `.github/workflows/ci-sandbox.yml`, `.github/workflows/ci-backend.yml`, `.github/workflows/ci-pxe.yml`, `.github/workflows/ci-bridge.yml`
- Reference globalSetup: `packages/backend/ens-gateway/test/globalSetup.ts`, `packages/backend/ens-gateway/vitest.config.ts`
- sender-discovery: `packages/backend/sender-discovery/test/setup.ts`, `packages/backend/sender-discovery/test/sender-discovery.test.ts`, `packages/backend/sender-discovery/src/db/index.ts`, `packages/backend/sender-discovery/docker-compose.yml`, `packages/backend/sender-discovery/vitest.config.ts`
- email-registry: `packages/backend/email-registry/test/setup/db.ts`, `packages/backend/email-registry/test/registryStore.test.ts`, `packages/backend/email-registry/test/emailRegistry.test.ts`, `packages/backend/email-registry/test/escrowStore.test.ts`, `packages/backend/email-registry/docker-compose.yml`, `packages/backend/email-registry/vitest.config.ts`, `packages/backend/email-registry/src/test/setup.ts`
- Contracts package (post-rename): `packages/contracts/package.json` (now `@obsidion/contracts`)
- SDK tests: `packages/sdk/test/` (13 top-level test groups)
- Root workspace: `package.json`, `pnpm-workspace.yaml`
