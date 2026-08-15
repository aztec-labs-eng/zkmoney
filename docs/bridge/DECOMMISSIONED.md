---
title: Retired zk.money bridge stack
---

# Retired zk.money bridge stack

zk.money removed its custom CREATE2 stealth-deposit, ENS gateway, bridge relayer, and withdrawal implementation on 2026-07-03. Current L1→L2 deposits use SIPA, tag resolution reads the Oxide Registry, and current L2→L1 withdrawals use Oxide.

This file records the removal. The deleted design and operation guides remain available in Git history.

## Cutover status

Before deletion, the owner confirmed that no device receiving the cutover build contained a non-terminal legacy deposit or a pending withdrawal. Persisted terminal legacy records no longer render. No migration or balance transfer was required.

## Legacy deployments

- The development and staging ENS gateway, bridge relayer, and their PostgreSQL data remain available for legacy branch builds.
- The deployed Sepolia `ObsidionStealthResolver`, `StealthDepositFactory`, and historical `StealthDeposit` contracts remain on-chain. The deployed gateway and relayer continue to serve historical addresses.
- The existing Terraform configuration for these deployments remains unchanged.

## Sources

- [Current SIPA deposit guide](./sipa-deposits.md)
- [Current withdrawal guide](./withdrawals.md)
- [Infrastructure configuration](../../iac/)

The following deletion commits identify the last full copies of the removed zk.money code. The parent of each commit contains the code that the commit removed.

| Commit | Removed code |
| --- | --- |
| [`fbc7525c5`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/fbc7525c5a0d667928e67aca8e105bd1433521c8) | Front-core deposit and withdrawal stores, trackers, stealth services, mobile deposit and withdrawal flows, and relayer client configuration. |
| [`79f3c1631`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/79f3c1631c1f9874a0df788b027ebc0ef960d15b) | The complete `packages/backend/bridge-relayer` package. |
| [`fe29863f9`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/fe29863f9f431648d36c5039d7d5a80f4efdc7db) | The complete `packages/backend/ens-gateway` package, front-core `TagService`, mobile `TagAttestService`, and the XMTP bot registration path. |
| [`3e70bff5e`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/3e70bff5e6fed1b1c44ac5ecfdda4e22a22b89f1) | `packages/l1-bridge` stealth primitives, contracts, tests, and deployment scripts. |
| [`ac16bcf02`](https://github.com/aztec-labs-eng/obsidion-wallet/commit/ac16bcf02908fc57c895e2ffe7f17adbc348a9a6) | The remaining `packages/l1-bridge` package in [PR #605](https://github.com/aztec-labs-eng/obsidion-wallet/pull/605). |
