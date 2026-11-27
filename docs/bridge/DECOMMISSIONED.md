---
title: CREATE2 stealth / ens-gateway decommission record
---

# CREATE2 stealth / ens-gateway decommission record

The bespoke tag + stealth-deposit stack was removed from this branch on 2026-07-03. SIPA (see
[sipa-deposits.md](sipa-deposits.md)) is the only deposit flow, and tag resolution reads the oxide
Registry. The custom withdrawal stack was also retired. Current withdrawals are oxide-native:
the relayers of the wallet's Oxide periphery finalize L2→L1 exits through the Atlatl Pool (see
[withdrawals.md](withdrawals.md)).

## Drain gate (pre-deletion checklist)

Confirmed by the owner on 2026-07-03, before any deletion landed: **no device receiving the cutover
build holds a non-terminal legacy deposit or an in-flight withdrawal.** Persisted terminal legacy
records simply stop rendering; nothing needed migration or drainage.

## What still runs (owner scope — untouched by this branch)

- The DEPLOYED dev/staging ens-gateway, bridge-relayer, and their Postgres data keep serving
  legacy-branch builds indefinitely.
- The deployed Sepolia stealth contracts (`ObsidionStealthResolver`, `StealthDepositFactory`,
  historic `StealthDeposit` instances) remain on-chain; the deployed relayer/gateway keep serving
  historical addresses.
- All iac/ (terraform) for the above is intentionally unchanged.

## Code-recovery pointers

Each deletion commit's parent holds the last full copy of what it removed:

| Commit      | Removed                                                                       |
| ----------- | ----------------------------------------------------------------------------- |
| `fbc7525c5` | Client stacks: front-core deposit/withdrawal stores + trackers + stealth services; mobile deposit/withdraw flows, relayer client config |
| `79f3c1631` | `packages/backend/bridge-relayer` (whole package)                              |
| `fe29863f9` | `packages/backend/ens-gateway` (whole package), front-core `TagService`, mobile `TagAttestService`, xmtp-bot registration path |
| `3e70bff5e` | l1-bridge stealth primitives: `SweepManager`, stealth ECDH/derivation, CREATE2 helpers, `StealthDeposit`/`StealthDepositFactory`/`ObsidionStealthResolver` contracts + tests + deploy scripts |
| `ac16bcf02` | Full removal of the remaining `packages/l1-bridge` package (PR #605)           |

The retired specifications were deleted later. `a1048af00` holds their last copies:

- `docs/bridge/stealth-bridge.md`: the CREATE2 stealth deposit and custom withdrawal stack.
- `docs/bridge/ens-resolution.md`: the Sepolia ENSIP-10 and CCIP-Read integration for `ens-gateway`.
- `docs/bridge/tee-operations.md`: the operator runbook for the bridge-relayer TEE stack.
