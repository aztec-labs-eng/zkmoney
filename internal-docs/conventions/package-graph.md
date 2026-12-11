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

Canonical package tests are sandbox-free and convention-owned. In the SDK every `*.test.ts` is a unit test; tests that need the sandbox opt in with `.sandbox.test.ts`, which `vitest.sandbox.config.ts` collects behind `pnpm test:sandbox`, and CI cuts that inventory across runners with Vitest's `--shard`, so there is no shard list to maintain and a forgotten suffix fails in the sandbox-free job instead of vanishing. The canonical config contains broad patterns plus a quarantine of individually named files that fail for reasons unrelated to any environment, each with its reason; it also replaces `fetch` so a test that reaches past loopback fails rather than passing on a runner with internet. Sandbox, live-testnet, native and environment-backed tests have separate tasks or workflows, also by suffix: front-core's L1 tests are `*.l1.test.ts` under `pnpm test:l1` (an in-process L1 sim, so no Foundry; node rather than the unit config's jsdom), and account-service's Docker Postgres suites are `*.pg.test.ts` under `pnpm test:pg`. A canonical `test` must pass on a machine with no Foundry, Docker, sandbox or network.

A test that crosses a package boundary belongs in the consuming package's graph through a declared development dependency; a test that exercises higher-layer behavior must live in that higher layer.

Committed-artifact freshness checks that need no environment are canonical package tests. The contracts package's paylink freshness test reads the committed zkJWT verification key and the two core pins directly, so it needs no dedicated workflow.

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

`@obsidion/l1-deployer` imports no workspace package. It reads the forge output of `@obsidion/l1-contracts` (`packages/l1-contracts/solidity/out`) and two files of `@obsidion/contracts`: its pin list and the Broadcaster artifact that its pin extract writes. It declares neither package as a dependency, because either edge would put that package's TypeScript build and the Oxide adapter in the deployer's closure. Root `build:l1-deployer` runs the forge compile alone (`build:solidity`), the pin extract, and then the deployer's own closure. An install for the deployer names `@obsidion/l1-contracts` beside that closure, for the libraries the forge project compiles against. The Oxide periphery workflows prepare with exactly that install and that command, not with `pnpm bootstrap`: the deployer uses none of the contract bindings that bootstrap regenerates and checks.

Contract compilation, codegen and artifact transformation live under `packages/contracts/scripts/`, selected through normal package ownership. Root `pnpm build-contracts` and `pnpm codegen` remain the entry points. The transformer uses `.cjs` to retain CommonJS execution inside the contracts ESM package.

## The card build boundary

The card repository (`aztec-labs-eng/zkmoney-card`) is the submodule `vendor/zkmoney-card`, which bootstrap and CI check out like `vendor/oxide`. Its browser package `@zkmoney-card/wallet` is a workspace member, but it exports only `dist`, and the card repository builds that with its own toolchain: corepack pnpm 12 and TypeScript 7. `@obsidion/card-build` represents that boundary as a private build-only workspace node, and it alone writes `vendor/zkmoney-card/packages/wallet/dist`. Its script installs the card workspace, compiles the vault contract alone and runs the card repository's wallet build. The vault's Noir dependencies come from the card repository's own `vendor/oxide`, so that nested submodule is checked out too. A stamp in `dist` names the inputs, so a warm build does nothing. Packages that declare `@zkmoney-card/*` reach the adapter through their declared dependency closure; root graph builds exclude the upstream `@zkmoney-card/*` package scripts. The sandbox's card services need the full card build, and `card-build.sh` does it (`SANDBOX_CARD=1`).

## Graph guard

Run:

```shell
pnpm graph:check
```

Every workspace import, including `@oxide/*`, must be declared in the importing package's manifest.

The guard parses TypeScript and JavaScript imports and fails when a workspace edge is undeclared, when a relative import escapes into an unowned repository path, when the workspace graph contains a cycle, when an atomic task orchestrates another package, or when an Oxide or card consumer cannot reach its build adapter. Obsidion packages are the audit surface, while every root-workspace package—including vendored `@oxide/*` packages—is a resolvable import target. Because an uninitialized Oxide submodule would otherwise remove those targets from pnpm's inventory and blind the import audit, the guard fails when any declared Oxide target is absent. It does the same for a declared `@zkmoney-card/*` target and `vendor/zkmoney-card`. Generated standalone Oxide runtime copies are excluded, and so are `generation-v5`'s adapter and checkout: they compile inside the pinned v5 wallet commit against that commit's packages. Its `build:bundle` builds another checkout, so it is not a `build` task: `ci-generation-v5.yml` runs it when its inputs change, and the web deploys restore or run it. The guard also pins repository-wide parity fixtures outside any one consumer package.

Core's runtime-isolation assertion is collected by its canonical `node --test` suite in `packages/core/test/isolation.test.mjs`; it checks every declared runtime export after the package build. The reorg driver lives beside its front-core E2E consumer in `packages/front-core/test/e2e/reorg-l1.mjs`, so it needs no unowned-import exception or cross-package edge.

The sandbox bring-up scripts, fixtures and resolver-circuit builder live in `packages/tooling/sandbox-env`. Its canonical `test` collects the sandbox-free shell regressions from `test/dev-env/`; Foundry-backed publisher checks live under `test/native/` and run through `test:native` in the existing sandbox workflow.
