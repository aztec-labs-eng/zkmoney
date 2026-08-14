---
title: CREATE2 stealth / ens-gateway decommission record
---

# CREATE2 stealth / ens-gateway decommission record

The custom tag and stealth-deposit implementation was removed from this branch on 2026-07-03. SIPA is the
only deposit flow, and tag resolution reads the oxide Registry. The custom withdrawal implementation was
also retired. Current withdrawals are Oxide-native: Oxide's hosted relayer finalizes L2→L1 exits through
the Atlatl Pool.

## Pre-deletion check

The owner confirmed on 2026-07-03, before deletion, that **no device receiving the cutover build
contained a non-terminal legacy deposit or a pending withdrawal.** Persisted terminal legacy
records stop rendering. No migration or balance transfer was required.

## Deployed systems retained outside this branch

- The DEPLOYED dev/staging ens-gateway, bridge-relayer, and their Postgres data keep serving
  legacy-branch builds indefinitely.
- The deployed Sepolia stealth contracts (`ObsidionStealthResolver`, `StealthDepositFactory`,
  historic `StealthDeposit` instances) remain on-chain; the deployed relayer/gateway keep serving
  historical addresses.
- All Terraform configuration for these deployed systems is intentionally unchanged.

## Sources

- [Current SIPA deposit design](../../DESIGN.md#344-sipa-deposit-note-discovery-setup)
- [Current Oxide withdrawal design](../../DESIGN.md#242-withdrawals)
- [Infrastructure configuration](../../iac/)

The following deletion commits identify the last full copies of the removed zk.money code. Each commit's
parent contains the code that the commit removed.

| Commit      | Removed                                                                       |
| ----------- | ----------------------------------------------------------------------------- |
| [`fbc7525c5`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/fbc7525c5a0d667928e67aca8e105bd1433521c8) | Client stacks: front-core deposit/withdrawal stores + trackers + stealth services; mobile deposit/withdraw flows, relayer client config |
| [`79f3c1631`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/79f3c1631c1f9874a0df788b027ebc0ef960d15b) | `packages/backend/bridge-relayer` (whole package) |
| [`fe29863f9`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/fe29863f9f431648d36c5039d7d5a80f4efdc7db) | `packages/backend/ens-gateway` (whole package), front-core `TagService`, mobile `TagAttestService`, xmtp-bot registration path |
| [`3e70bff5e`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/3e70bff5e6fed1b1c44ac5ecfdda4e22a22b89f1) | l1-bridge stealth primitives: `SweepManager`, stealth ECDH/derivation, CREATE2 helpers, `StealthDeposit`/`StealthDepositFactory`/`ObsidionStealthResolver` contracts + tests + deploy scripts |
| [`ac16bcf02`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/ac16bcf02908fc57c895e2ffe7f17adbc348a9a6) | Full removal of the remaining `packages/l1-bridge` package ([PR #605](https://github.com/aztec-labs-eng/obsidion-wallet/pull/605)) |
