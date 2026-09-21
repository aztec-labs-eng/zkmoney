---
title: zk.money Documentation Index
---

# zk.money documentation index

For mobile build and package documentation, start with [`mobile/README.md`](mobile/README.md).

This index covers every tracked human-authored document in `docs/`: the Markdown files other than
this index. Files under `docs/.obsidian/` are editor configuration or plugin metadata, not
human-authored docs, and are excluded. This index does not list package-local READMEs, generated
design-system documentation, plugin metadata, or top-level scorecards. See
[`scorecards/README.md`](../scorecards/README.md) for the scorecards.

Lifecycle labels:

- `current` — maintained description of shipped architecture or behavior.
- `historical` — retired, superseded, or stale material retained for context only.
- `proposal` — design that is not implemented.
- `ops` — operator, deployment, migration, or verification procedure.
- `contributor` — setup, implementation, upgrade, or authoring guidance.

Product naming is mid-transition from Obsidion to zk.money to Ultra, so all three names still appear
in docs and code.

## Read first

| Lifecycle     | Document                               | Scope                                                                                                                                      |
| ------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `contributor` | [`mobile/README.md`](mobile/README.md) | Mobile documentation hub for the React Native workspace, native JSI replacements, wrappers, build guides, and package-specific references. |

## Accounts and private state

| Lifecycle | Document                                                   | Scope                                                                                                                                                                                            |
| --------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `current` | [`account/README.md`](account/README.md)                   | Unified `ObsidionAccountAlpha` reference: the passkey key committed into the address (`immutables_hash` preimage), MSK derivation, entrypoints, authwits, cancellation, and security boundaries. |
| `ops`     | [`account/web-passkey-rps.md`](account/web-passkey-rps.md) | Browser and desktop RP selection, deployment order, disposable state and validation.                                                                                                             |
| `current` | [`account/secret-key.md`](account/secret-key.md)           | Passkey WebAuthn-PRF derivation of the MSK, provider compatibility, persistence, recovery, and failure modes.                                                                                    |
| `current` | [`account/cancel-retry.md`](account/cancel-retry.md)       | Same-nonce transaction races: the cancel entrypoint, the SDK cancel primitive, persistence, and lifecycle resolution. No wallet surface uses it today.                                           |

## Deposits and withdrawals

| Lifecycle | Document                                             | Scope                                                                                                                                                                         |
| --------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `current` | [`bridge/sipa-deposits.md`](bridge/sipa-deposits.md) | Current L1→L2 SIPA deposits: fresh counterfactual addresses, resolution and proof checks, sweeping, lazy deposit consumption, phase tracking, recovery, and trust boundaries. |
| `current` | [`bridge/withdrawals.md`](bridge/withdrawals.md)     | Current L2→L1 withdrawals: private burn, proven-message lifecycle, Oxide-hosted and permissionless Pool finalization, client tracking, delays, and freeze/refund paths.       |

## Fees and sponsorship

| Lifecycle | Document                     | Scope                                                                                                                                                                                                                                                              |
| --------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `current` | [`fees/fpc.md`](fees/fpc.md) | ObsidionFPC App-Attest sponsorship and ClaimFPC NameClaim subscriptions, quotas, and immutable Merkle policies. Also covers subscription-gated SIPA self-broadcast sponsorship and distinguishes the L1 onboarding paymaster from the development-only SponsorFPC. |

## Paylinks and messaging

| Lifecycle | Document                                                           | Scope                                                                                                                                             |
| --------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `current` | [`paylink/paylinks.md`](paylink/paylinks.md)                       | Direct and email paylinks: lifecycle, inline link encoding, reconstruction, claiming, refunds, and known gaps.                                    |
| `current` | [`paylink/paylink-contracts.md`](paylink/paylink-contracts.md)     | Noir escrow contracts, shared note and lifecycle primitives, per-flavor claims, refunds, replay protection, and per-link bindings.                |
| `current` | [`paylink/zkjwt-proof-caching.md`](paylink/zkjwt-proof-caching.md) | Email-paylink zkJWT proof caching, address binding, registry revalidation, freshness, reuse, and invalidation.                                    |
| `current` | [`messaging/xmtp.md`](messaging/xmtp.md)                           | XMTP identity and client lifecycle, signed Registry binding, transfer notifications, payment requests, and ConnectBack delivery and verification. |

## Protocol migration

| Lifecycle | Document                                                                                             | Scope                                                                                                                                         |
| --------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `current` | [`state-migration/mobile-migration-integration.md`](state-migration/mobile-migration-integration.md) | Mobile v4→v5 migration architecture, on-device phases, separate frozen and current toolchains, harness status, and install-over verification. |

## Operations and verification

| Lifecycle | Document                                                           | Scope                                                                                                                                                                                                                                       |
| --------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ops`     | [`desired-frontend-deployment.md`](desired-frontend-deployment.md) | Saved frontend releases requested by Oxide, compatibility checks, profile preservation and recovery.                                                                                                                                        |
| `ops`     | [`deploy-runbook.md`](deploy-runbook.md)                           | Mainnet operator procedure for deploying the L2 Obsidion contracts, funding, validating, and handing off registry state (the L1 `OxideAccountFactory` is oxide's, read from their manifest — not a deploy step).                            |
| `ops`     | [`mainnet-migration-checklist.md`](mainnet-migration-checklist.md) | Mainnet activation checklist: owner/value matrix, runtime and build configuration, dry-run limits, sequencing, smoke tests, and rollback expectations.                                                                                      |
| `ops`     | [`reorg-verification.md`](reorg-verification.md)                   | Automated and manual procedures for forcing reorgs and verifying wallet demotion, recovery, and epoch-prune behavior.                                                                                                                       |
| `ops`     | [`sandbox-e2e-runbook.md`](sandbox-e2e-runbook.md)                 | Exercising a wallet feature against the real local sandbox rather than demo fixtures: bring-up, health assertion, onboarding, DAI funding, swap-on-withdraw as the worked example, teardown, and the failure modes that surface as silence. |
| `ops`     | [`ci-shared-e2e.md`](ci-shared-e2e.md)                             | Single-job shared E2E stack, native parallel lanes, suite isolation and reporting.                                                                                                                                                          |
| `ops`     | [`mobile/sandbox.md`](mobile/sandbox.md)                           | Local mobile sandbox setup with the same Oxide manifest structure as hosted environments, including contract and service deployment, funding, app configuration, smoke checks, and troubleshooting.                                         |
| `ops`     | [`analytics/environments.md`](analytics/environments.md)           | Staging/production metrics routing, project credentials, dashboard seeding, and release verification.                                                                                                                                       |
| `ops`     | [`analytics/dashboards.md`](analytics/dashboards.md)               | Usage-metrics reporting layer: the ULT-719 outcome → PostHog panel / k=5 view mapping, five funnel dashboards, cross-cutting panels, the gated Postgres precision views, and durable error-report dashboards and operations.                |

## Mobile implementation and contributor guides

| Lifecycle     | Document                                                         | Scope                                                                                                                                                   |
| ------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contributor` | [`mobile/QUICKSTART.md`](mobile/QUICKSTART.md)                   | Requirements and steps for initial setup, native builds, CocoaPods, and device launch.                                                                  |
| `current`     | [`mobile/generations.md`](mobile/generations.md)                 | Current v4/v5 architecture: separate frozen v4 and active v5 native trees, wrappers, Metro resolution, and boot paths.                                  |
| `contributor` | [`mobile/FOUNDATION.md`](mobile/FOUNDATION.md)                   | React Native `@aztec/foundation` fork differences, dependencies, upgrade procedure, and usage.                                                          |
| `contributor` | [`mobile/PXE.md`](mobile/PXE.md)                                 | Use of upstream PXE, mobile prover/store/simulator injection, and upgrades.                                                                             |
| `contributor` | [`mobile/proving-progress.md`](mobile/proving-progress.md)       | Where each proving stage is emitted (the wallet's `proveTx` boundary and the injected prover), the `ProvingStage` union, perf logs, and package layout. |
| `contributor` | [`mobile/acvm_rn_js.md`](mobile/acvm_rn_js.md)                   | Native ACVM JSI module architecture, API, build steps, and performance.                                                                                 |
| `contributor` | [`mobile/bb-rn-js.md`](mobile/bb-rn-js.md)                       | Native Barretenberg replacement architecture, API, upstream divergence, integration, build, and performance.                                            |
| `contributor` | [`mobile/noirc_abi_rn.md`](mobile/noirc_abi_rn.md)               | Native Noir ABI JSI module architecture, API, limitations, and build steps.                                                                             |
| `contributor` | [`mobile/circuit-simulator.md`](mobile/circuit-simulator.md)     | Standalone React Native circuit simulator, ACVM-backed API, upstream differences, and performance notes.                                                |
| `contributor` | [`mobile/native-prover.md`](mobile/native-prover.md)             | Standalone React Native private-kernel prover, architecture, upstream differences, dependencies, and upgrade procedure.                                 |
| `contributor` | [`mobile/sqlite-store.md`](mobile/sqlite-store.md)               | OP-SQLite PXE key-value store implementation, API, schema, performance configuration, and storage layout.                                               |
| `contributor` | [`mobile/metro-polyfills.md`](mobile/metro-polyfills.md)         | Metro aliases, custom resolution, polyfills, mocks, block list, workspace handling, and debugging.                                                      |
| `contributor` | [`mobile/sign-in-with-google.md`](mobile/sign-in-with-google.md) | iOS Google OAuth client configuration, authorization and nonce flow, OIDC registry audiences, and dependencies.                                         |

## Conventions

| Lifecycle     | Document                                                               | Scope                                                                                     |
| ------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `contributor` | [`conventions/sequence-diagrams.md`](conventions/sequence-diagrams.md) | Repository rules and preflight checklist for GitHub-renderable Mermaid sequence diagrams. |
| `contributor` | [`conventions/package-graph.md`](conventions/package-graph.md)         | pnpm-owned non-mobile task graph, atomic package scripts, the Oxide build adapter, graph checks, and affected-task commands. |

## Historical retired bridge stack

These documents describe the deleted custom CREATE2 stealth, ENS gateway, bridge-relayer, and TEE
operations stack. They remain only for historical context and links to recover deleted code. Do not
use them to describe or operate the current SIPA deposit and Oxide-hosted withdrawal flows.

| Lifecycle    | Document                                               | Scope                                                                                                                  |
| ------------ | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `historical` | [`bridge/DECOMMISSIONED.md`](bridge/DECOMMISSIONED.md) | Decommission record, pre-deletion drain gate, remaining legacy deployments, and links for recovering deleted code.     |
| `historical` | [`bridge/stealth-bridge.md`](bridge/stealth-bridge.md) | Retired CREATE2 stealth deposit and custom withdrawal stack specification.                                             |
| `historical` | [`bridge/ens-resolution.md`](bridge/ens-resolution.md) | Retired Sepolia ENSIP-10 and CCIP-Read integration for the deleted `ens-gateway`.                                      |
| `historical` | [`bridge/tee-operations.md`](bridge/tee-operations.md) | Stale operator runbook for the deleted custom bridge-relayer TEE stack; it does not apply to current Oxide operations. |

## Proposals

These designs are not implemented. Do not treat them as current product behavior.

| Lifecycle  | Document                                                       | Scope                                                                                                   |
| ---------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `proposal` | [`proposals/deposit-from-l2.md`](proposals/deposit-from-l2.md) | Proposed deposits from EVM L2s such as Arbitrum and Base through automated L2→L1→Aztec routing.         |
| `proposal` | [`proposals/paylink-ideas.md`](proposals/paylink-ideas.md)     | Ideas for universal payment links, auto-portal addresses, UltraTag, offramp integrations, and claim UX. |

## Deployment continuity

- [Account identity generations](account/identity-generations.md)
- [Canonical staging releases](deployments/canonical-staging.md)

## Notion upstream and contribution rule

Some documents come from the ZKPassport Notion workspace's “zk.money protocol docs” hub, and design
work may continue there. The copy committed in this repository is authoritative for this codebase
and must stay accurate to the implementation. If you do not have Notion access, edit the repository
document and note in the PR that someone must sync the change to Notion. Do not leave the repository
copy stale.
