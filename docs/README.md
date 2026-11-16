---
title: zk.money Documentation Index
---

# zk.money documentation index

This index covers every tracked human-authored document in `docs/`: the Markdown files other than this index. Files under `docs/.obsidian/` are editor configuration or plugin metadata, not human-authored docs, and are excluded. This index does not list package-local READMEs, generated design-system documentation, or plugin metadata.

Lifecycle labels:

- `current` — maintained description of shipped architecture or behavior.
- `historical` — retired, superseded, or stale material retained for context only.
- `proposal` — design that is not implemented.
- `ops` — operator, deployment, migration, or verification procedure.
- `contributor` — setup, implementation, upgrade, or authoring guidance.

Product naming is mid-transition from Obsidion to zk.money to Ultra, so all three names still appear in docs and code.

## Architecture

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`architecture/README.md`](architecture/README.md) | System overview: components, third parties, environments, and how services find their configuration. Start here. |
| `current` | [`architecture/edge-and-network.md`](architecture/edge-and-network.md) | Every public hostname, the request path through CloudFront, WAF and the ALB, the svc proxy, edge security layers, and the VPC. |
| `current` | [`architecture/runtime-flows.md`](architecture/runtime-flows.md) | Sequence diagrams for wallet boot, name claims, campaign checks, metrics, screening, deposits, withdrawals, retired JWK task status and tag links. |
| `current` | [`architecture/delivery.md`](architecture/delivery.md) | CI checks, staging CD, `Deploy zkMoney`, backend rolls, production releases, PR previews, and CI identities. |

Infrastructure runbooks (bring-up, operations, services, wallet hosting, campaign) live with the Terraform: start at [`iac/README.md`](../iac/README.md).

## Accounts and private state

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`account/README.md`](account/README.md) | Unified `ObsidionAccountAlpha` reference: the passkey set committed into the address (`immutables_hash` preimage), MSK derivation, entrypoints, authwits, and security boundaries. |
| `ops`     | [`account/web-passkey-rps.md`](account/web-passkey-rps.md)               | Browser and desktop RP selection, deployment order, disposable state and validation.                                                                  |
| `current` | [`account/secret-key.md`](account/secret-key.md) | Passkey WebAuthn-PRF derivation of the MSK, provider compatibility, persistence, recovery and failure modes, and backup passkeys: who is admitted, the envelope that seals the MSK on L1, nudges, the Passkeys sheet's leave and close rules, and catch-up on other browsers. |
| `current` | [`account/l1-settled-depth.md`](account/l1-settled-depth.md) | Why the backup passkey add counts an Ethereum block settled one block behind the tip and re-reads the sweep after the re-root instead of waiting for finality: the reorg data, the cost, what it does not cover. |
| `current` | [`account/backup-passkey-add.md`](account/backup-passkey-add.md) | Adding a backup passkey end to end: the plan, the root passkey's signature, the L2 funding exit, the L1 user operation that installs the key and updates the registry, settlement, the re-root, the L2 balance move and its approvals, what the add costs, and where the switch and the telemetry are documented. |
| `current` | [`account/identity-generations.md`](account/identity-generations.md) | How sign-in finds an account after Oxide replaces its L1 account factory: a generation (one ClaimFPC and the factory, implementation and NamePortal its `Config` pins), the catalog built from the config profile, which generation finds the account and which ClaimFPC pays, and the boundaries. |

## Deposits and withdrawals

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`bridge/sipa-deposits.md`](bridge/sipa-deposits.md) | Current L1→L2 SIPA deposits: fresh counterfactual addresses, resolution and proof checks, sweeping, lazy deposit consumption, phase tracking, recovery, and trust boundaries. |
| `proposal` | [`bridge/sipa-pipeline.md`](bridge/sipa-pipeline.md) | One L1 observation per tick for every tracked SIPA and flavor: portal deposits by commitment, token flows by topic, holdings by Multicall3, one cursor per deployment, the RPC budget, the stranded-funds gaps and the phased plan. |
| `current` | [`bridge/withdrawals.md`](bridge/withdrawals.md) | Current L2→L1 withdrawals: private burn into the plain withdrawal executor, finalization-request broadcast and owner recovery events, proven-message lifecycle, Oxide-hosted relaying and self-finalization from recovery data, the L1 `TeeRegistry`, client tracking, delays, and freeze/refund paths. |
| `current` | [`bridge/savings-moves.md`](bridge/savings-moves.md) | Savings moves between the DAI and sUSDS bridges: how the deployment's Sky feature names them, the protocol fee, release tip and escrow tip a move pays, their DAI unit, the executor that takes each fee and where it goes. |

## Fees and sponsorship

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`fees/fpc.md`](fees/fpc.md) | ClaimFPC NameClaim subscriptions, quotas, and immutable Merkle policies. Also covers subscription-gated SIPA self-broadcast sponsorship and distinguishes the L1 onboarding paymaster from the development-only SponsorFPC. |

## Paylinks and messaging

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`paylink/paylinks.md`](paylink/paylinks.md) | Direct and email paylinks: lifecycle, inline link encoding, reconstruction, claiming, refunds, and known gaps. |
| `current` | [`paylink/paylink-contracts.md`](paylink/paylink-contracts.md) | Noir escrow contracts, shared note and lifecycle primitives, per-flavor claims, refunds, replay protection, and per-link bindings. |
| `current` | [`paylink/zkjwt-proof-caching.md`](paylink/zkjwt-proof-caching.md) | Email-paylink zkJWT proof caching, address binding, registry revalidation, freshness, reuse, and invalidation. |
| `current` | [`paylink/golden-ticket.md`](paylink/golden-ticket.md) | Paylink golden ticket: the link pays for the recipient's registration, the Noir proof and account-service entitlement behind the ticket schedule, the burn, and the signup, activation and recovery flows. |
| `ops` | [`paylink/swap-claim-tests.md`](paylink/swap-claim-tests.md) | The paylink swap tests (a link claimed as USDC to an Ethereum address, direct and email-locked): what they prove, how to run them against the local sandbox, and their CI limits. |
| `current` | [`messaging/xmtp.md`](messaging/xmtp.md) | XMTP identity and client lifecycle, signed Registry binding, transfer notifications, payment requests and the inbox for requests from non-contacts, and ConnectBack delivery and verification. |

## Protocol migration

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `current` | [`state-migration/metadata-migration.md`](state-migration/metadata-migration.md) | Moving a registered account's record and funds to a new Oxide deployment. |

## Operations and verification

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `ops` | [`deploy-runbook.md`](deploy-runbook.md) | Mainnet operator procedure for deploying the L2 Obsidion contracts, funding, validating, and handing off registry state (the L1 `OxideAccountFactory` is oxide's, read from their manifest — not a deploy step). |
| `ops` | [`named-deployments.md`](named-deployments.md) | Independent playground environment with multiple v6 wallet deployments, active and archive node defaults, and same-origin migration from v5. |
| `ops` | [`mainnet-migration-checklist.md`](mainnet-migration-checklist.md) | Mainnet activation checklist: owner/value matrix, runtime configuration, cutover blockers, and what only the staged-mainnet smoke can validate. |
| `ops` | [`reorg-verification.md`](reorg-verification.md) | Automated and manual procedures for forcing reorgs and verifying wallet demotion, recovery, and epoch-prune behavior. |
| `ops` | [`sandbox-e2e-runbook.md`](sandbox-e2e-runbook.md) | Exercising a wallet feature against the real local sandbox rather than demo fixtures: bring-up, health assertion, onboarding, DAI funding, worked examples (swap-on-withdraw, frozen-portal and two-rollup migration, email paylinks), teardown, and the failure modes that surface as silence. |
| `ops` | [`triage-runbook.md`](triage-runbook.md) | What `/sf:triage` needs to reproduce a bug report: the trust assumptions that rule reports out of scope, the full-stack profile, logs and databases, and what the local stack cannot reproduce. |
| `ops` | [`ci-shared-e2e.md`](ci-shared-e2e.md) | Single-job shared E2E stack, native parallel lanes, suite isolation and reporting. |
| `ops` | [`ci-metrics.md`](ci-metrics.md) | CI run and job records sent to the shared Loki: what is sent, how to query it, the ingestion key, and re-sending. |
| `ops` | [`analytics/environments.md`](analytics/environments.md) | Staging/production metrics routing, project credentials, dashboard seeding, release verification, and the wallet geography rollout checks. |
| `ops` | [`analytics/dashboards.md`](analytics/dashboards.md) | Usage-metrics reporting layer: the ULT-719 outcome → PostHog panel / k=5 view mapping, the fifteen seeded dashboards (signup, send, withdraw, deposit, paylink, passkeys, backup passkeys, upgrade and others), cross-cutting panels, the country and region on consented wallet events, the gated Postgres precision views, and error reports read from Postgres through the cloud-console. |
| `historical` | [`analytics/campaign-dashboards.md`](analytics/campaign-dashboards.md) | Retired launch-campaign metrics: the waitlist and queue dashboards, go/no-go thresholds, data-quality caveats, Postgres precision queries and the facts forwarder, kept for the history those dashboards still hold. |
| `ops` | [`cloud-console-read-contract.md`](cloud-console-read-contract.md) | Deprecated. Error-report read contract v1 for consoles: the restricted view and its columns, environment and 90-day visibility, the per-database reader login and its privileges, provisioning effects, migration prerequisites and the change policy. |
| `ops` | [`cloud-console-maintenance.md`](cloud-console-maintenance.md) | Manual error-report purge and legacy classification: read visibility versus physical deletion and backups, preview and execute commands, Fargate one-off runs, evidence gates, retries and owners. |
| `ops` | [`cloud-console-cutover.md`](cloud-console-cutover.md) | Deprecated. Per-environment removal of the error-report PostHog export after console readiness: release gates, deployment and worker shutdown check, zero-export checks, rollback, PostHog report object retirement and the historical event decision. |
| `ops` | [`limits-validation.md`](limits-validation.md) | Validation of the wallet limits: per-operation limit, shared deposit capacity, pending-deposit reasons and recovery, sponsorship allowance and limits help, with evidence kinds, commands, results, known failures and external gates. |
| `current` | [`web-wallet/custom-endpoints.md`](web-wallet/custom-endpoints.md) | Node, L1 RPC and enclave URLs: their three sources (editor, build, config profile) and why each exists, what a node can and cannot do to the wallet, the L1 boot check and its refusals, where every L1 RPC is checked for `eth_simulateV1`, per-node stores and scan cursors, and the desktop launcher's role. |
| `current` | [`web-wallet/preview-config-editor.md`](web-wallet/preview-config-editor.md) | Preview-only Settings editor, complete profile field map, adjacent build and browser inputs, draft behavior, recovery, and local setup. |

## Conventions

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `contributor` | [`conventions/wallet-architecture.md`](conventions/wallet-architecture.md) | The wallet architecture and coding guidelines: the engine, the data model, the **Page**, **Session**, **Services**, **Queries** and **Tasks**, operations, layout, copy, errors, tests, lint, performance and debt. The reference for every change to `web-wallet`, `front-core` and `passkey-web`. |
| `contributor` | [`proposals/web-wallet-refactor-preamble.md`](proposals/web-wallet-refactor-preamble.md) | The preamble at the top of every web wallet refactor slice prompt: when to stop and report, rules the guidelines do not state, layout, lint, review findings, tests, the slice process and what to report back. The root `AGENTS.md` requires it for every refactor slice. |
| `contributor` | [`conventions/sequence-diagrams.md`](conventions/sequence-diagrams.md) | Repository rules and preflight checklist for GitHub-renderable Mermaid sequence diagrams. |
| `contributor` | [`conventions/package-graph.md`](conventions/package-graph.md)         | pnpm-owned task graph, atomic package scripts, the Oxide build adapter, and graph checks. |
| `contributor` | [`conventions/public-immutable-reads.md`](conventions/public-immutable-reads.md) | Why the sdk reads a `PublicImmutable` through the node, what it relies on, its parity test and removal condition. |
| `current` | [`conventions/trust-assumptions.md`](conventions/trust-assumptions.md) | What the wallet assumes to be trusted rather than defends against, cited by ID to use as evidence for ruling bug and security reports out of scope. |
| `contributor` | [`conventions/aztec-deploy-plan-patch.md`](conventions/aztec-deploy-plan-patch.md) | Why `@aztec-labs/aztec` is patched with `planDeployment`, what it relies on, its drift guard and removal condition. |
| `contributor` | [`conventions/dependency-patches.md`](conventions/dependency-patches.md) | Every pnpm patch to a dependency: what it changes, the test-only switch that gates it, its upstream fix, the test that fails without it, and when it goes. |
| `contributor` | [`conventions/test-all.md`](conventions/test-all.md) | The build and test approach's goals, which every change keeps to; `scripts/test-all.sh`: every test at once, one process per test file, each on its own light node, L1 sim or in-process E2E world; how CI3 runs them. |
| `contributor` | [`conventions/bb-ios-settings.md`](conventions/bb-ios-settings.md) | Why the web wallet gives bb.js its iOS memory and SRS settings on an iPad, what it relies on, its drift test and removal condition. |
| `contributor` | [`conventions/noir-nix-build.md`](conventions/noir-nix-build.md) | `ENABLE_NIX=1`: the Noir contracts compiled with Nix in Docker and cached in the Nix store and, with `NIMBUS_CACHE` set, Nimbus on development machines, never in CI or deployments; the per-package cache key, parity with the host build, timings and updating the locks. |
| `contributor` | [`conventions/pinned-contracts.md`](conventions/pinned-contracts.md) | The committed artifacts of every Noir package the wallet builds: builds extract them instead of compiling; the source, byte and class-id checks; how and when to re-pin. |

## Historical retired bridge stack

These documents describe the deleted custom CREATE2 stealth, ENS gateway, bridge-relayer, and TEE operations stack. They remain only for historical context and links to recover deleted code. Do not use them to describe or operate the current SIPA deposit and Oxide-hosted withdrawal flows.

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `historical` | [`bridge/DECOMMISSIONED.md`](bridge/DECOMMISSIONED.md) | Decommission record, pre-deletion drain gate, remaining legacy deployments, and links for recovering deleted code. |
| `historical` | [`bridge/stealth-bridge.md`](bridge/stealth-bridge.md) | Retired CREATE2 stealth deposit and custom withdrawal stack specification. |
| `historical` | [`bridge/ens-resolution.md`](bridge/ens-resolution.md) | Retired Sepolia ENSIP-10 and CCIP-Read integration for the deleted `ens-gateway`. |
| `historical` | [`bridge/tee-operations.md`](bridge/tee-operations.md) | Stale operator runbook for the deleted custom bridge-relayer TEE stack; it does not apply to current Oxide operations. |

## Proposals

These designs are not implemented. Do not treat them as current product behavior.

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `proposal` | [`proposals/deposit-from-l2.md`](proposals/deposit-from-l2.md) | Proposed deposits from EVM L2s such as Arbitrum and Base through automated L2→L1→Aztec routing. |
| `proposal` | [`proposals/paylink-ideas.md`](proposals/paylink-ideas.md) | Ideas for universal payment links, auto-portal addresses, UltraTag, offramp integrations, and claim UX. |
| `proposal` | [`proposals/web-wallet-rewrite.md`](proposals/web-wallet-rewrite.md) | Analysis of web-wallet, front-core and passkey-web and a phased plan around one storage, state, task and error model; the refactor slices follow its in-place path (section 10). |
| `proposal` | [`proposals/xmtp-bootstrap-handle.md`](proposals/xmtp-bootstrap-handle.md) | Making the bootstrap EOA the wallet's XMTP address, so messaging reachability needs no L1 write and no signed binding. |

## Implemented design records

These proposals shipped. The current behavior is in the current documents above, such as [`bridge/sipa-deposits.md`](bridge/sipa-deposits.md); these records keep the reasoning behind it.

| Lifecycle | Document | Scope |
| --- | --- | --- |
| `historical` | [`proposals/sipa-intents.md`](proposals/sipa-intents.md) | Design of the generic SIPA intent: one stealth-deposit primitive bound to an `intentHash`, with deposit, registration and migration as intents with their own executors. |
| `historical` | [`proposals/registration-fee.md`](proposals/registration-fee.md) | Design of registration by deposit: name registration as the first SIPA intent, the claim server's NameClaim, the minimum deposit and the fee routed to the FPC pool, and why the X sign-in gate went. |
| `historical` | [`proposals/registration-fee-plan.md`](proposals/registration-fee-plan.md) | Stacked-PR delivery plan for registration by deposit across oxide and this repository, superseded in part by the generic-intent rebuild; its header lists which tracks survive. |
| `historical` | [`proposals/registration-terms-and-admission.md`](proposals/registration-terms-and-admission.md) | Deltas for operator-signed `{fee, minDeposit}` registration terms in place of the fee waiver, wallet entry gated on waitlist admission, and a wallet that runs without a name. |

## Notion upstream and contribution rule

Some documents come from the ZKPassport Notion workspace's “zk.money protocol docs” hub, and design work may continue there. The copy committed in this repository is authoritative for this codebase and must stay accurate to the implementation. If you do not have Notion access, edit the repository document and note in the PR that someone must sync the change to Notion. Do not leave the repository copy stale.
