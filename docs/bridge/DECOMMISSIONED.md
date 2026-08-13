---
title: CREATE2 stealth / ens-gateway decommission record
---

# CREATE2 stealth / ens-gateway decommission record

The custom tag and stealth-deposit implementation was removed from this branch on 2026-07-03. SIPA (see
DESIGN.md §3.4.4) is the only deposit flow, and tag resolution reads the oxide Registry. The custom
withdrawal implementation was also retired. Current withdrawals are Oxide-native: Oxide's hosted relayer
finalizes L2→L1 exits through the Atlatl Pool (see DESIGN.md §2.4.2).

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
- All iac/ (terraform) for the above is intentionally unchanged.

## Commits containing the removed code

Each deletion commit's parent holds the last full copy of what it removed:

| Commit      | Removed                                                                       |
| ----------- | ----------------------------------------------------------------------------- |
| `fbc7525c5` | Client stacks: front-core deposit/withdrawal stores + trackers + stealth services; mobile deposit/withdraw flows, relayer client config |
| `79f3c1631` | `packages/backend/bridge-relayer` (whole package)                              |
| `fe29863f9` | `packages/backend/ens-gateway` (whole package), front-core `TagService`, mobile `TagAttestService`, xmtp-bot registration path |
| `3e70bff5e` | l1-bridge stealth primitives: `SweepManager`, stealth ECDH/derivation, CREATE2 helpers, `StealthDeposit`/`StealthDepositFactory`/`ObsidionStealthResolver` contracts + tests + deploy scripts |
| `ac16bcf02` | Full removal of the remaining `packages/l1-bridge` package (PR #605)           |
