---
title: The planDeployment patch to @aztec-labs/aztec
---

# The planDeployment patch to @aztec-labs/aztec

`patches/@aztec-labs__aztec@7.0.0-nightly.20261110.patch` adds `planDeployment` to `@aztec-labs/aztec/deploy`. It is an exception to the rule against locally patching `@aztec/*` logic: pnpm applies it to the package's built output on every install.

## Why it exists

A release's profile holds every contract address, and those addresses are deterministic before anything is sent. The framework's only public entry point, `runDeployment`, resolves them and then funds and sends in the same call. The plan it reports carries account addresses but no contract addresses. They reach the caller only through `output`, after execution.

`planDeployment(spec)` runs the same first phases as `runDeployment` — connect, resolve accounts and deterministic addresses, inventory what is on chain, report the plan — and returns the plan. It funds nothing, sends nothing and writes no deploy state. Each plan step also carries `address` and `classId` where the run has resolved them: a contract with deferred initializer args has no address until its dependencies are in place, and a register-mode contract has no class id.

## What it relies on

- `runDeployment`'s phase order in `yarn-project/aztec/src/deploy/runner.ts` at `aztec-labs-eng/aztec-node` `v7.0.0-nightly.20261110`: fees are prepared and state is persisted only after the plan is reported.
- The internal `DeploymentRun` maps `contractAddresses` and `classIds`, keyed by step alias.

## Drift

pnpm refuses to install when the patch no longer applies, so a version bump cannot silently drop or misapply it. No test compares `planDeployment`'s addresses with the ones `runDeployment` deploys.

## Removal

Upstream gap: `aztec-labs-eng/aztec-node` exports no plan-only entry point from `yarn-project/aztec/src/deploy/`, and no upstream PR is open. When a stable release that the vendored Oxide pin also takes ships one, use it, delete the patch and its `patchedDependencies` entry, and delete this file. Owner: the deploy tooling owners (`/packages/tooling/` in `.github/CODEOWNERS`).
