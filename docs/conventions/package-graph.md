---
title: Package graph and task execution
---

# Package graph and task execution

The root pnpm workspace is the authority for the non-mobile package graph. `dependencies`, `devDependencies`, `optionalDependencies`, and `peerDependencies` declare graph edges; CI routing files do not define package ownership. Mobile remains a nested workspace with its own lockfile and task graph.

Package `build`, `test`, and `typecheck` scripts are atomic: they operate on that package only. They must not invoke another package through `pnpm --filter`, `pnpm --prefix`, or a relative directory. This makes a package task a stable unit that CI can schedule and cache. From a clean checkout, use a root graph command rather than invoking a package build directly:

```shell
pnpm build:sdk
pnpm build:front-core
pnpm build:web-deps
pnpm build:mobile-deps
pnpm build:backend
pnpm build:non-mobile
```

Those commands use pnpm's dependency selectors and recursive runner. pnpm topologically orders the selected closure; it does not replace package management and there is no second project graph to maintain.

Canonical package tests are sandbox-free and convention-owned. In the SDK every `*.test.ts` is a unit test; tests that need the sandbox opt in with `.sandbox.test.ts`, which `vitest.sandbox.config.ts` collects behind `pnpm test:sandbox`, and CI cuts that inventory across runners with Vitest's `--shard`, so there is no shard list to maintain and a forgotten suffix fails in the sandbox-free job instead of vanishing. The canonical config contains broad patterns plus a quarantine of individually named files that fail for reasons unrelated to any environment, each with its reason; it also replaces `fetch` so a test that reaches past loopback fails rather than passing on a runner with internet. Sandbox, live-testnet, native and environment-backed tests have separate tasks or workflows, also by suffix: front-core's anvil-backed L1 tests are `*.anvil.test.ts` under `pnpm test:anvil`, and account-service's Docker Postgres suites are `*.pg.test.ts` under `pnpm test:pg`. A canonical `test` must pass on a machine with no Foundry, Docker, sandbox or network.

Committed-artifact freshness checks that need no environment are canonical package tests, not CI capabilities. The backend's paylink freshness test reads the committed zkJWT verification key and the two core pins directly, so ordinary graph selection covers changes to the checker, constants or contract artifact without a dedicated workflow.

Shared behavior must also have one dependency-free owner rather than being duplicated to avoid a dependency. `@obsidion/core/oxide` owns platform-neutral Oxide manifest validation, acquisition and pinned-entry policy for front-core and backend consumers; it adds no workspace or runtime dependency and keeps backend-only work free of the Aztec-heavy front-end graph. `@obsidion/metrics-policy` similarly owns the web products' shared analytics build target, artifact check and deployment-configuration audit without becoming the metrics API.

## The Oxide build boundary

The stock build scripts in the vendored Oxide workspace are not equivalent to the subset this repository supports: `build-oxide-tee.mjs` also prepares the pinned Foundry artifacts, generates ABIs, stubs frozen refund artifacts, and deliberately excludes the unrelated `noir-contracts.js` path from the TEE build. `@obsidion/oxide-build` represents that boundary as a private build-only workspace node. Packages that need compiled `@oxide/*` output reach the adapter through their declared dependency closure; root graph builds exclude the upstream `@oxide/*` package scripts themselves.

## Graph guard

Run:

```shell
pnpm graph:check
```

The guard parses non-mobile TypeScript and JavaScript imports and fails when a workspace edge is undeclared, when a relative import escapes into an unowned repository path, when the workspace graph contains a cycle, when an atomic task orchestrates another package, or when an Oxide consumer cannot reach the build adapter. Obsidion packages are the audit surface, while every root-workspace package—including vendored `@oxide/*` packages—is a resolvable import target. Because an uninitialized Oxide submodule would otherwise remove those targets from pnpm's inventory and blind the import audit, the guard fails when any declared Oxide target is absent; the repository-invariants job initializes the pinned submodule and runs an undeclared-import regression in that same workspace. Generated standalone Oxide runtime copies are excluded. The importable zero-dependency reorg driver is the sole explicit unowned-relative-import exception because its dedicated workflow owns invalidation for both the CLI and front-core's environment-backed test. The guard also pins repository-wide parity fixtures outside any one consumer package.

## Environment capability owners

Environment-backed suites are represented by private, code-free `@obsidion/ci-*` workspace packages. Their dependencies state which product packages the environment exercises: Postgres, full sandbox e2e, launch campaign, SDK sandbox, sandbox FPC, front-core's anvil suite and mobile unit tests each have one graph owner. When an environment starts consuming another package, update that capability package's manifest; do not add the product package to `scripts/ci-plan.mjs`. The mobile owner is additionally checked against every root-package `link:` target declared anywhere in the nested mobile workspace, so adding or removing a cross-workspace mobile dependency cannot silently leave CI selection stale.

The planner contains only the stable translation from capability-owner package names to GitHub workflow outputs. Mobile source paths, native mobile, Terraform and the standalone Electron launcher remain explicit external targets because they are not members of the root pnpm workspace.

## Affected selection

`scripts/ci-plan.mjs` is the non-mobile CI planning boundary. It owns no package groups. It finds the workspace package that contains each changed file, asks pnpm for that package's dependent closure, then asks pnpm for the dependency closure needed to build those affected packages. Finally, it exposes only the `build`, `test`, and `typecheck` tasks that those packages actually declare.

```shell
pnpm ci:plan
pnpm ci:plan --base origin/next
pnpm ci:plan --base origin/next --json
```

The human-readable output is useful locally. The JSON form is the stable hand-off to `scripts/run-ci-plan.mjs` and contains:

- `directPackages`: packages that own a changed file;
- `affectedPackages`: those packages plus their transitive dependents;
- `buildPackages`: the dependency closure required to build the affected set;
- `tasks`: declared build, test, and typecheck commands for those sets;
- `capabilities`: environment-backed suites selected from affected package owners;
- `requirements`: heavyweight prerequisites such as the Oxide build boundary and compiled contract artifacts;
- `repositoryFiles`: GitHub automation that runs repository invariants without invalidating product packages;
- `outsideWorkspaceFiles`: changed files that the package graph cannot own.

Root manifests, the root TypeScript configuration, patches, shared parity fixtures, and the planner, executor, canonical-test cache and graph guard themselves are workspace-global inputs and deliberately select every non-mobile package. A small number of sources outside package directories are assigned to the structural seam they implement: the vendored Oxide tree and its builder seed `@obsidion/oxide-build`, the root contract build/codegen scripts seed `@obsidion/contracts`, and the sandbox bring-up scripts under `scripts/dev-env/` seed the e2e capability owner. This is package ownership, not a list of downstream product domains; pnpm derives every consumer from declared dependencies.

Everything under `.github/` selects the repository invariants only. It never widens package or environment selection, whatever it might affect at run time; CODEOWNERS review protects that tree instead. Root developer-tool configuration (`.editorconfig`, `.gitignore`, `.nvmrc`, `.prettierignore`, `.prettierrc`, and `.prettierrc.json`) is repository-only rather than an unknown input that fails open across every product target. Developer tooling with no product output (`scripts/passkeys/`, the core isolation assertion, the nuke-and-rebuild and version-bump scripts) and harnesses whose workflows trigger on their own paths (the reorg harness) are repository-only for the same reason; `scripts/deployctl` selects the Terraform target and the SwiftUI theme-drift script selects mobile. Any other file under `scripts/` is unknown and fails open.

Mobile remains excluded because it is a nested pnpm workspace with a separate lockfile and native toolchain; the root lockfile therefore selects neither mobile target. Mobile, Terraform, and the standalone Electron launcher are explicit external targets. The nested wallet's ordinary Vitest suite is invalidated by its linked root packages; the expensive macOS native parity suite is reserved for bb-rn, the mobile Aztec foundation fork, its simulator harness, and the Alpha Account Noir package it pins. Ordinary markdown schedules no work, bundled product markdown resolves to its owning package, and any other unknown non-documentation input fails open to the complete non-mobile graph rather than silently skipping CI.

The required gate asks the planner for the changed-file inventory, executes the returned build tasks topologically, then runs only the affected packages' canonical `test` and `typecheck` tasks. If a package declares byte-identical `build` and `typecheck` commands, the latter is omitted as a duplicate. Environment-backed suites are attached to package owners: for example, the full sandbox e2e suite has a graph-only package that depends on every service it boots, so changing config-service reaches that suite through an ordinary dependency edge rather than a routing-table path. The runner shares the existing pnpm and Noir package caches; unaffected package tasks are omitted entirely.

The package workflow also passes `--cache-tests` to the runner. Each affected canonical `test` has its own GitHub Actions pass marker. Its key covers tracked files in that package and every transitive root-workspace dependency (including development dependencies), all other tracked repository inputs outside the nested mobile workspace (including Terraform fixtures and the vendored Oxide gitlink), the test command, and the Node platform/version. Nested package files belong to their most specific owner, so an account-service change does not invalidate backend's own test marker unless backend declares that dependency. Exact cache hits with a matching marker skip only that package's test; builds and typechecks still run. Cache lookup failure runs the test, and a marker is saved only after the selected test batch passes. This cache applies to sandbox-free canonical tests, not to the mobile workspace.

The shared sandbox E2E job caches successful ordinary, expiry, canary and migration shards separately. The lightweight suite-map job restores their pass markers and removes exact hits from the expensive runner matrix; manual workflow dispatch bypasses these hits. Each shard key follows the `@obsidion/ci-sandbox-e2e` dependency closure plus shared repository inputs and the suite manifest. A shard includes its own spec files and shared support code, so an expiry-spec edit does not invalidate ordinary. The backend deployment `Dockerfile.service` is the one image-only exclusion: sandbox E2E pulls Postgres and Redis with Docker Compose and starts backend services from source, so a change only to that image recipe can reuse a previous E2E pass. Compose files, service source and sandbox scripts remain key inputs. A failed shard never saves a pass marker, and a missing or malformed marker runs the shard.

Affected leaf applications run their declared production builds as ordinary package tasks: for example, a front-core change reaches web-wallet and runs its complete Vite bundle with the configured 8 GB Node heap. This is deliberate dependent-build validation, and the measured full graph remains within the package job's budget.

A test that crosses a package boundary belongs in the consuming package's graph through a declared development dependency; a test that exercises higher-layer behavior must live in that higher layer. Adding a new package or dependency therefore changes CI selection through the same manifest edit needed to build the code—there is no second domain map to update.

## Planner behaviour contract

The plan JSON carries `version: 4`; the executor rejects any other. `node --test scripts/ci-plan.test.mjs` pins the statements below over a synthetic graph, so they hold without snapshotting the package inventory. The repository-invariants job runs it.

- A changed file belongs to the most specific workspace package containing it.
- An explicit changed-file list is isolated from unrelated working-tree changes.
- A package change selects that package, its transitive dependents, and the dependency closure required to build their declared tasks.
- Structural inputs outside package directories seed a real package boundary: Oxide inputs seed `@obsidion/oxide-build`, and contract compiler/codegen inputs seed `@obsidion/contracts`.
- Every package the planner names by string — structural-input owners, capability owners and the build requirements — must exist in the workspace; a stale name fails the plan rather than selecting nothing.
- Root manifests, the root lockfile, shared patches and the planner, executor and graph guard select the complete non-mobile workspace without enabling external targets.
- An unknown non-documentation input fails open instead of silently skipping CI.
- Ordinary documentation schedules no work; bundled product documentation selects the package and external bundle that consume it.
- Everything under `.github/` selects repository invariants only and never widens package or environment selection.
- Known root developer-tool configuration selects repository invariants only instead of failing open across product and external targets.
- Known developer tooling and self-triggering harnesses under `scripts/` are repository-only; the sandbox bring-up scripts seed the e2e owner; unknown scripts fail open.
- A rename affects both the old and new package owners.
- Pull-request planning uses the complete PR file list; push planning uses the complete pushed range.
- A draft workflow dispatch resolves the open pull request at the dispatched head; if it cannot establish that diff completely, planning fails open.
- Only declared `build`, `test`, and `typecheck` scripts become package tasks.
- A byte-identical `typecheck` following `build` is omitted as duplicate work.
- Package build tasks are emitted before package test and typecheck tasks; an empty task plan is valid and unknown plan schema versions are rejected.
- Environment-backed suites are enabled from affected graph owners rather than file-domain lists.
- Changes to root packages linked by the nested mobile workspace select mobile unit tests without pulling mobile into the root pnpm graph.
- Mobile-native parity is limited to the native forks, their harness and the Alpha Account Noir package; ordinary mobile changes and the root lockfile do not select it.
- Terraform and the standalone Electron launcher remain explicit external targets and do not widen the root package graph.
