---
title: Package graph and task execution
---

# Package graph and task execution

The root pnpm workspace is the authority for the package graph. `dependencies`, `devDependencies`, `optionalDependencies`, and `peerDependencies` declare graph edges; CI routing files do not define package ownership.

Package `build`, `test`, and `typecheck` scripts are atomic: they operate on that package only. They must not invoke another package through `pnpm --filter`, `pnpm --prefix`, or a relative directory. This makes a package task a stable unit that CI can schedule and cache. From a clean checkout, use a root graph command rather than invoking a package build directly:

```shell
pnpm build:sdk
pnpm build:front-core
pnpm build:web-deps
pnpm build:backend
pnpm build:tooling
pnpm build:packages
```

Those commands use pnpm's dependency selectors and recursive runner. pnpm topologically orders the selected closure; it does not replace package management and there is no second project graph to maintain.

Canonical package tests are sandbox-free and convention-owned. In the SDK every `*.test.ts` is a unit test; tests that need the sandbox opt in with `.sandbox.test.ts`, which `vitest.sandbox.config.ts` collects behind `pnpm test:sandbox`, and CI runs that inventory side by side in one job, so there is no file list to maintain and a forgotten suffix fails in the sandbox-free job instead of vanishing. The canonical config contains broad patterns plus a quarantine of individually named files that fail for reasons unrelated to any environment, each with its reason; it also replaces `fetch` so a test that reaches past loopback fails rather than passing on a runner with internet. Sandbox, live-testnet, native and environment-backed tests have separate tasks or workflows, also by suffix: front-core's anvil-backed L1 tests are `*.anvil.test.ts` under `pnpm test:anvil`, and account-service's Docker Postgres suites are `*.pg.test.ts` under `pnpm test:pg`. A canonical `test` must pass on a machine with no Foundry, Docker, sandbox or network.

Committed-artifact freshness checks that need no environment are canonical package tests, not CI capabilities. The contracts package's paylink freshness test reads the committed zkJWT verification key and the two core pins directly, so ordinary graph selection covers changes to the checker, constants or contract artifact without a dedicated workflow.

Shared behavior must also have one dependency-free owner rather than being duplicated to avoid a dependency. `@obsidion/core/oxide` owns platform-neutral Oxide manifest validation, acquisition and pinned-entry policy for front-core and backend consumers; it adds no workspace or runtime dependency and keeps backend-only work free of the Aztec-heavy front-end graph. `@obsidion/metrics-policy` similarly owns the web products' shared analytics build target, artifact check and deployment-configuration audit without becoming the metrics API.

## Source resolution

A workspace library lists its TypeScript source under a `source` export condition, before `types`, `import` and `require`. Consumers typecheck, test and serve the dev server against that source, so a consumer's `typecheck` and `test` do not need the library's `dist`. Nothing that ships reads the condition: `vite build`, `tsc` emit and Node at runtime resolve `dist`.

- A library has two tsconfigs. `tsconfig.build.json` emits `dist` and resolves its dependencies' `dist`. `tsconfig.json` extends it with `customConditions: ["source"]` and `noEmit`; `typecheck`, ESLint and editors read it. A `noEmit` consumer sets `customConditions` in its own `tsconfig.json`.
- A Vitest config sets `resolve.conditions: ["source"]`. Vitest 2 runs Vite 5, which adds the list to its defaults and also uses it for SSR. Vitest 3 adds its own defaults to both environments, so it also needs `ssr.resolve.conditions: ["source"]`. Do not add Vite's `defaultServerConditions` there: their `module` condition selects ESM builds that Node cannot load, for example `@aws-sdk/core`'s `dist-es`.
- A Vite 6+ app replaces Vite's default conditions when it sets the option, so its dev server sets `["source", ...defaultClientConditions]`. It does so only when `command === "serve"`, and its production bundle does not change.
- `@obsidion/contracts` exports only `dist`, because its source is generated. Its consumers still need `pnpm build:contracts` before they typecheck or test.

## Compiler strictness

Every package with a tsconfig extends `@obsidion/lint-config/tsconfig.strict.json`: `strict`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax` and `isolatedModules`. A package can add a check. It must not turn one of these off. The packages share one set because a consumer that typechecks a dependency's source does so under its own options. `noUncheckedIndexedAccess` stays a per-package choice, so shared source must compile with it on and off.

`verbatimModuleSyntax` also controls how esbuild and Vite transpile a file, including files outside a `tsconfig` `include`, such as Vite configs and tsx scripts. Import a type with `import type { A }`. `import { type A }` keeps a side-effect import of the module. A class that a file uses only as a type also needs `import type`: TypeScript does not flag it, and the import is emitted. Core sets `lib: ["ES2022"]` and types its fetch seam by shape, so a Node consumer without DOM types can compile it.

## The Oxide build boundary

The stock build scripts in the vendored Oxide workspace are not equivalent to the subset this repository supports: `build-oxide-tee.mjs` also prepares the pinned Foundry artifacts, generates ABIs, stubs frozen refund artifacts, and deliberately excludes the unrelated `noir-contracts.js` path from the TEE build. `packages/oxide-build/scripts/build-oxide-tee.mjs` implements it. `@obsidion/oxide-build` represents that boundary as a private build-only workspace node. Packages that need compiled `@oxide/*` output reach the adapter through their declared dependency closure; root graph builds exclude the upstream `@oxide/*` package scripts themselves.

Contract compilation, codegen and artifact transformation live under `packages/contracts/scripts/`, selected through normal package ownership. Root `pnpm build-contracts` and `pnpm codegen` remain the entry points. The transformer uses `.cjs` to retain CommonJS execution inside the contracts ESM package.

### CI caching of Oxide outputs

`.github/actions/cache-oxide-build` prepares the adapter outputs for the package-plan job, account-service Postgres tests, and every SDK/web consumer of `build-dist-chain` (including sandbox and reorg jobs). The independent cache contains the L1 Yarn dependencies, Forge artifacts and vendor stamp, generated ABIs, and the nine vendored TypeScript packages' `dest/` directories. `.github/scripts/oxide-build-cache.mjs` owns the path list for both restore and save. Its exact key covers the Oxide pin, adapter, lockfile, cache implementation, and Foundry installer; OS, architecture, and Node ABI separate native dependencies. The Node 22 Postgres job and Node 24 sandbox jobs therefore warm separate entries.

On an exact hit, the action refreshes only the cached `dest/` files' timestamps: fresh checkouts give unchanged sources newer mtimes than an archive's outputs, and the adapter uses those times to decide whether to compile. It then runs the adapter, which skips the expensive steps and recreates any missing refund stubs. Refund circuit targets are outside this cache; frozen-refund consumers explicitly compile them with `OXIDE_REFUND_CIRCUITS=required`. The preview dependency cache separately includes its compiled refund circuits.

The SDK/web dist cache owns only wallet package outputs. The Oxide action runs even when that cache hits, so either cache can miss independently. After a cold build succeeds, its Oxide outputs are saved immediately, before package tests or sandbox startup. Concurrent cold jobs may each build; later jobs and runs reuse the result even if the producer's tests fail. Package selection and the declared build graph remain unchanged.

To check this in CI:

1. Run the selected jobs once to populate `oxide-build-v1-*`; the new SDK/web cache versions also start cold.
2. Rerun the jobs. The Oxide cache should hit, with no Yarn install, Forge compile, ABI generation, or `Building @oxide/… dest/` messages. E2E's `oxide-vendor.log` should also contain no TypeScript rebuilds during sandbox startup.
3. Change a wallet source covered by the SDK/web cache key without changing the Oxide pin, lockfile, or adapter. The wallet cache should miss while Oxide still hits. An Oxide pin or adapter change must instead produce a new Oxide key.

## Graph guard

Run:

```shell
pnpm graph:check
```

Every workspace import, including `@oxide/*`, must be declared in the importing package's manifest.

The guard parses TypeScript and JavaScript imports and fails when a workspace edge is undeclared, when a relative import escapes into an unowned repository path, when the workspace graph contains a cycle, when an atomic task orchestrates another package, or when an Oxide consumer cannot reach the build adapter. Obsidion packages are the audit surface, while every root-workspace package—including vendored `@oxide/*` packages—is a resolvable import target. Because an uninitialized Oxide submodule would otherwise remove those targets from pnpm's inventory and blind the import audit, the guard fails when any declared Oxide target is absent; the repository-invariants job initializes the pinned submodule. Generated standalone Oxide runtime copies are excluded, and so are `generation-v5`'s adapter and checkout: they compile inside the pinned v5 wallet commit against that commit's packages. Its `build:bundle` builds another checkout, so it is not a `build` task: the planner never selects it, `ci-generation-v5.yml` runs it when its inputs change, and the web deploys restore or run it. The guard also pins repository-wide parity fixtures outside any one consumer package.

Core's runtime-isolation assertion is collected by its canonical `node --test` suite in `packages/core/test/isolation.test.mjs`; it checks every declared runtime export after the package build. The reorg driver lives beside its front-core E2E consumer in `packages/front-core/test/e2e/reorg-l1.mjs`, so it needs no unowned-import exception or cross-package edge.

The sandbox bring-up scripts, fixtures and resolver-circuit builder live in `packages/tooling/sandbox-env`. Its canonical `test` collects the sandbox-free shell regressions from `test/dev-env/`; Foundry-backed publisher checks live under `test/native/` and run through `test:native` in the existing sandbox workflow.

## Environment capability owners

Environment-backed suites are represented by private, code-free workspace packages under `packages/ci/`. Their dependencies state which product packages the environment exercises: Postgres, full sandbox e2e, SDK sandbox, sandbox FPC and front-core's environment-backed suites (its anvil suite and its metadata-migration sandbox suites) each have one graph owner. When an environment starts consuming another package, update that capability package's manifest; do not add the product package to `packages/tooling/ci-planner/ci-plan.mjs`.

The planner contains only the stable translation from capability-owner package names to GitHub workflow outputs. Terraform and the standalone Electron launcher remain explicit external targets because they are not members of the root pnpm workspace.

## Affected selection

`@obsidion/ci-planner` owns the planner, executor, graph checker and planner tests in `packages/tooling/ci-planner`. It has no product dependencies or consumers, so changes to it select only its own canonical test. The root `ci:plan`, `ci:run-plan` and `graph:check` commands remain entry points; the planner uses only Node built-ins and pnpm's manifest inventory, so CI can load it before installing dependencies.

`packages/tooling/ci-planner/ci-plan.mjs` is the CI planning boundary. It owns no package groups. It finds the workspace package that contains each changed file, asks pnpm for that package's dependent closure, then asks pnpm for the dependency closure needed to build those affected packages. Finally, it exposes only the `build`, `test`, and `typecheck` tasks that those packages actually declare.

```shell
pnpm ci:plan
pnpm ci:plan --base origin/main
pnpm ci:plan --base origin/main --json
```

The human-readable output is useful locally. The JSON form is the stable hand-off to `packages/tooling/ci-planner/run-ci-plan.mjs` and contains:

- `directPackages`: packages that own a changed file;
- `affectedPackages`: those packages plus their transitive dependents;
- `buildPackages`: the dependency closure required to build the affected set;
- `tasks`: declared build, test, and typecheck commands for those sets;
- `capabilities`: environment-backed suites selected from affected package owners;
- `requirements`: heavyweight prerequisites such as the Oxide build boundary and compiled contract artifacts.

The executor reads only `version` and `tasks`. CI passes those two fields as `CI_PLAN_VERSION` and `CI_PLAN_TASKS`, not the whole plan: a plan's file lists grow with the diff and can pass Linux's 128 KB limit on one env string. Locally, pass the whole plan with `pnpm ci:run-plan --plan <path>`.

Repository invariants run on every CI run that passes the existing draft guard, including documentation-only changes. They build core for the manifest-factory and publication checks' parser CLI. They are unconditional workflow work, not a planner capability. Files without a package owner or explicit external mapping add no package tasks or environment capabilities. There is no global-input category, repository-only allowlist, or unknown-input fallback to the complete graph. Root manifests, lockfiles, scripts, configuration and `.github/` changes therefore do not widen package or environment selection, alone or alongside a package change; CODEOWNERS review protects `.github/`.

A small number of sources outside package directories retain explicit ownership: the vendored Oxide tree seeds `@obsidion/oxide-build`, and the error-report reader provisioner `iac/scripts/cloud-console-reader.sh` seeds `@obsidion/zkmoney-api`, whose Postgres suite runs its SQL. The provisioner also selects the Terraform target. These are explicit exceptions to ordinary directory ownership; pnpm derives their consumers from declared dependencies.

`@obsidion/deployctl` owns the deployment router and uses normal package selection. The backend image recipe and its Dockerfile-specific ignore file live together in `packages/backend`, so normal package ownership selects them. Terraform and the standalone Electron launcher are explicit external targets. Ordinary markdown adds no package or environment tasks; bundled product markdown resolves to its owning package. Explicit `--all` selection and an incomplete event diff still select the complete graph and all external targets.

The required gate asks the planner for the changed-file inventory, executes the returned build tasks topologically, then runs only the affected packages' canonical `test` and `typecheck` tasks. If a package declares byte-identical `build` and `typecheck` commands, the latter is omitted as a duplicate. Environment-backed suites are attached to package owners: for example, the full sandbox e2e suite has a graph-only package that depends on every service it boots, so changing config-service reaches that suite through an ordinary dependency edge rather than a routing-table path. The runner shares the existing pnpm and Noir package caches; unaffected package tasks are omitted entirely.

Affected leaf applications run their declared production builds as ordinary package tasks: for example, a front-core change reaches web-wallet and runs its complete Vite bundle with the configured 8 GB Node heap. This is deliberate dependent-build validation, and the measured full graph remains within the package job's budget.

A test that crosses a package boundary belongs in the consuming package's graph through a declared development dependency; a test that exercises higher-layer behavior must live in that higher layer. Adding a new package or dependency therefore changes CI selection through the same manifest edit needed to build the code—there is no second domain map to update.

## Planner behaviour contract

The plan JSON carries `version: 7`; the executor rejects any other. Version 7 removes the `workspaceGlobalFiles`, `repositoryFiles`, and `outsideWorkspaceFiles` fields and the `repoChecks` capability. Repository invariants run unconditionally in the workflow. `pnpm --filter @obsidion/ci-planner test` pins the statements below over a synthetic graph, so they hold without snapshotting the package inventory. Normal package selection schedules this test; the repository-invariants job runs the graph checker.

- A changed file belongs to the most specific workspace package containing it.
- An explicit changed-file list is isolated from unrelated working-tree changes.
- A package change selects that package, its transitive dependents, and the dependency closure required to build their declared tasks.
- Structural inputs outside package directories seed a real package boundary: Oxide inputs seed `@obsidion/oxide-build`, and the error-report reader provisioner seeds `@obsidion/zkmoney-api` in addition to the Terraform target.
- Every package the planner names by string — structural-input owners, capability owners and the build requirements — must exist in the workspace; a stale name fails the plan rather than selecting nothing.
- Repository invariants run on every CI run that passes the existing draft guard, independently of planner outputs.
- Files without package or explicit external ownership add no package tasks or capabilities, including new files the planner has never seen.
- Root manifests, lockfiles, shared configuration, scripts and `.github/` changes never widen package or environment selection.
- Ordinary documentation adds no package or environment tasks; bundled product documentation selects the package and external bundle that consume it.
- A rename affects both the old and new package owners.
- Pull-request planning uses the complete PR file list; push planning uses the complete pushed range.
- File count never widens selection. PR inventories must match GitHub's reported changed-file count; pushes use a Git tree diff between the before and after commits, fetching missing commits in shallow checkouts. An unavailable or incomplete diff still fails open.
- A draft workflow dispatch resolves the open pull request at the dispatched head; if it cannot establish that diff completely, planning fails open.
- Only declared `build`, `test`, and `typecheck` scripts become package tasks.
- A byte-identical `typecheck` following `build` is omitted as duplicate work.
- Package build tasks are emitted before package test and typecheck tasks; an empty task plan is valid and unknown plan schema versions are rejected.
- Environment-backed suites are enabled from affected graph owners rather than file-domain lists.
- Terraform and the standalone Electron launcher remain explicit external targets and do not widen the root package graph.
