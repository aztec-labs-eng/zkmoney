---
title: zk.money Documentation Index
---

# zk.money documentation index

Read [`DESIGN.md`](../DESIGN.md) first. It is the authoritative system design for the wallet, protocols, package architecture, backend services, CI, infrastructure, and release model. For mobile build and package documentation, start at the mobile hub in the read-first table below.

This index covers every tracked human-authored document in `docs/`: the 36 Markdown files other than this index plus the non-Markdown account benchmark. Files under `docs/.obsidian/` are editor configuration and bundled plugin metadata, not authored documentation, so they are deliberately excluded. Package-local READMEs, generated design-system documentation, plugin metadata, and the top-level scorecards remain with their owning trees and are not catalogued here.

Lifecycle labels:

- `current` — maintained description of shipped architecture or behavior.
- `historical` — retired, superseded, or stale material retained for context only.
- `proposal` — forward-looking design that is not shipped.
- `ops` — operator, deployment, migration, or verification procedure.
- `contributor` — active setup, implementation, upgrade, or authoring guidance.

Product naming is mid-transition from Obsidion to zk.money to Ultra, so all three names still appear in docs and code.

## Read first

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`DESIGN.md`](../DESIGN.md) | Read-first system design and current source of truth for end-to-end flows, trust boundaries, architecture, CI, infrastructure, and releases. |
| `contributor` | [`mobile/README.md`](mobile/README.md) | Mobile documentation hub for the React Native workspace, native JSI replacements, wrappers, build guides, and package-specific references. |

## Accounts and private state

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`account/README.md`](account/README.md) | Unified `ObsidionAccountAlpha` reference: account and key model, entrypoints, authwits, recovery, cancellation, and security boundaries. |
| `current` | [`account/secret-key.md`](account/secret-key.md) | Passkey WebAuthn-PRF derivation of the MSK, provider compatibility, persistence, recovery, and failure modes. |
| `current` | [`account/cancel-retry.md`](account/cancel-retry.md) | Same-nonce transaction races, user-facing cancel, retained speed-up primitives, persistence, and lifecycle resolution. |
| `current` | [`account/private-state-security.md`](account/private-state-security.md) | Private-state analysis behind append-only enabled keys and migration-on-compromise; updated from the earlier modular model to the current inline account. |
| `historical` | [`account/benchmark.txt`](account/benchmark.txt) | Stale modular-era `EcdsaK256Module` and pre-v5 gate data; not current account performance evidence. |

## Live money rails

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`bridge/sipa-deposits.md`](bridge/sipa-deposits.md) | Live L1→L2 SIPA rail: fresh counterfactual addresses, resolution and proof checks, sweeping, lazy deposit consumption, phase tracking, recovery, and trust boundaries. |
| `current` | [`bridge/withdrawals.md`](bridge/withdrawals.md) | Live L2→L1 rail: private burn, proven-message lifecycle, Oxide-hosted and permissionless Pool finalization, client tracking, delays, and freeze/refund paths. |

## Fees and sponsorship

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`fees/fpc.md`](fees/fpc.md) | Current ObsidionFPC App-Attest sponsorship and ClaimFPC NameClaim subscription, quota, immutable Merkle-policy, sponsored paylink, withdrawal, transfer, and SIPA coverage; also distinguishes the L1 onboarding paymaster and development-only SponsorFPC. |

## Paylinks and messaging

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`paylink/paylinks.md`](paylink/paylinks.md) | End-to-end direct and email paylinks: lifecycle, inline link encoding, reconstruction, claiming, refunds, and known gaps. |
| `current` | [`paylink/paylink-contracts.md`](paylink/paylink-contracts.md) | Noir escrow contracts, shared note and lifecycle primitives, per-flavor claims, refunds, replay protection, and per-link bindings. |
| `current` | [`paylink/zkjwt-proof-caching.md`](paylink/zkjwt-proof-caching.md) | Email-paylink zkJWT proof caching, address binding, registry revalidation, freshness, reuse, and invalidation. |
| `current` | [`messaging/xmtp.md`](messaging/xmtp.md) | XMTP identity and client lifecycle, signed Registry binding, transfer notifications, payment requests, and ConnectBack delivery and verification. |

## Protocol migration

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`state-migration/mobile-migration-integration.md`](state-migration/mobile-migration-integration.md) | Mobile v4→v5 migration architecture, on-device phases, frozen/current toolchain separation, harness status, and install-over verification. |

## Operations and verification

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `ops` | [`deploy-runbook.md`](deploy-runbook.md) | Mainnet operator procedure for deploying the L2 Obsidion contracts and L1 `OxideAccountFactory`, funding, validating, and handing off registry state. |
| `ops` | [`mainnet-migration-checklist.md`](mainnet-migration-checklist.md) | Mainnet activation master checklist: owner/value matrix, runtime and build configuration, dry-run limits, sequencing, smoke tests, and rollback expectations. |
| `ops` | [`reorg-verification.md`](reorg-verification.md) | Automated and manual recipes for forcing reorgs and verifying wallet demotion, recovery, and epoch-prune behavior. |
| `ops` | [`mobile/sandbox.md`](mobile/sandbox.md) | Local Oxide-shaped mobile sandbox bring-up, contract and service deployment, funding, app configuration, smoke checks, and troubleshooting. |

## Mobile implementation and contributor guides

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `contributor` | [`mobile/QUICKSTART.md`](mobile/QUICKSTART.md) | From-scratch prerequisites, setup, native builds, CocoaPods, and device launch. |
| `current` | [`mobile/generations.md`](mobile/generations.md) | Current dual-generation architecture: frozen v4 and active v5 native trees, wrappers, Metro boundary, and boot separation. |
| `contributor` | [`mobile/FOUNDATION.md`](mobile/FOUNDATION.md) | React Native `@aztec/foundation` fork differences, dependencies, upgrade procedure, and usage. |
| `contributor` | [`mobile/PXE.md`](mobile/PXE.md) | Upstream PXE consumption, injected proving-progress behavior, mobile injection, and upgrade procedure. |
| `contributor` | [`mobile/acvm_rn_js.md`](mobile/acvm_rn_js.md) | Native ACVM JSI module architecture, API, build steps, and performance. |
| `contributor` | [`mobile/bb-rn-js.md`](mobile/bb-rn-js.md) | Native Barretenberg replacement architecture, API, upstream divergence, integration, build, and performance. |
| `contributor` | [`mobile/noirc_abi_rn.md`](mobile/noirc_abi_rn.md) | Native Noir ABI JSI module architecture, API, limitations, and build steps. |
| `contributor` | [`mobile/circuit-simulator.md`](mobile/circuit-simulator.md) | Standalone React Native circuit simulator, ACVM-backed API, upstream differences, and performance notes. |
| `contributor` | [`mobile/native-prover.md`](mobile/native-prover.md) | Standalone React Native private-kernel prover, architecture, upstream differences, dependencies, and upgrade procedure. |
| `contributor` | [`mobile/sqlite-store.md`](mobile/sqlite-store.md) | OP-SQLite PXE key-value store implementation, API, schema, performance configuration, and storage layout. |
| `contributor` | [`mobile/metro-polyfills.md`](mobile/metro-polyfills.md) | Metro aliases, custom resolution, polyfills, mocks, block list, workspace handling, and debugging. |
| `contributor` | [`mobile/sign-in-with-google.md`](mobile/sign-in-with-google.md) | iOS Google OAuth client configuration, authorization and nonce flow, OIDC registry audiences, and dependencies. |

## Conventions

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `contributor` | [`conventions/sequence-diagrams.md`](conventions/sequence-diagrams.md) | Repository rules and preflight checklist for GitHub-renderable Mermaid sequence diagrams. |

## Historical retired bridge stack

These documents describe the deleted bespoke CREATE2 stealth, ENS gateway, bridge-relayer, and TEE operations stack. They are retained only for legacy context and recovery pointers; they must not be used to describe or operate the live SIPA and Oxide-hosted withdrawal rails above.

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `historical` | [`bridge/DECOMMISSIONED.md`](bridge/DECOMMISSIONED.md) | Decommission record, pre-deletion drain gate, surviving legacy deployments, and code-recovery pointers. |
| `historical` | [`bridge/stealth-bridge.md`](bridge/stealth-bridge.md) | Retired CREATE2 stealth deposit and bespoke withdrawal stack specification. |
| `historical` | [`bridge/ens-resolution.md`](bridge/ens-resolution.md) | Retired Sepolia ENSIP-10 and CCIP-Read integration for the deleted `ens-gateway`. |
| `historical` | [`bridge/tee-operations.md`](bridge/tee-operations.md) | Stale operator runbook for the deleted bespoke bridge-relayer TEE stack; not valid for the current Oxide fleet. |

## Proposals

These documents are explicitly unshipped and must not be read as current product behavior.

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `proposal` | [`proposals/deposit-from-l2.md`](proposals/deposit-from-l2.md) | Proposed deposits from EVM L2s such as Arbitrum and Base through automated L2→L1→Aztec routing. |
| `proposal` | [`proposals/paylink-ideas.md`](proposals/paylink-ideas.md) | Brainstorm for universal payment links, auto-portal addresses, UltraTag, offramp integrations, and claim UX. |

## Notion upstream and contribution rule

Some documents originate in the ZKPassport Notion workspace's “zk.money protocol docs” hub, where broader design work may continue. The copy committed in this repository is authoritative for this codebase and must stay accurate to the implementation. If you do not have Notion access, edit the repository document and flag in the PR that the Notion upstream needs to be synchronized; lack of Notion access is not a reason to leave the repo copy stale.
