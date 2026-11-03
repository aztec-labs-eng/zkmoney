# Generic asset and vault offering

Design plan, 2026-10-30, with the Option A work plan in
[`generic-asset-offering-work-plan.md`](generic-asset-offering-work-plan.md). Not implemented; the
work is split into PRs named `positions/*`.

## Goal Capsule

- **Objective:** zk.money users hold ETH and more yield vaults (Sky Savings, Morpho) as private
  balances and move funds between them and Main. The team adds a new vault or asset with a
  deployment and a config change, and with no wallet release.
- **Means:** reuse the primitives that exist today: one Oxide bridge per asset,
  withdraw-and-execute, the escrow pattern from Sky Savings, and the oxide manifest's `features`.
- **Product authority:** Niall Cheetham for the product decisions in this document. The team chooses
  the contract design from the options below.
- **Design chosen:** design A, the position escrow, on 2026-11-03 (see Design Options).

---

## Product Contract

### Summary

Each asset or vault becomes a **position**: a private balance on its own Oxide bridge. Funds move
between Main and a position, and never between two positions. One list drives what the wallet shows:
the manifest's features say what exists, and the zk.money profile says which of them the wallet
shows. One generic L1 contract converts Main's asset into a position's asset, so a new vault of a
supported kind needs no new contract. The first release ships the framework, Sky through it, and one
Morpho vault. ETH follows soon after.

### Problem Frame

Users ask for ETH and for more yield, and Savings has traction. Each new asset is a one-off
integration today. Sky Savings needed about ten wallet modules and Sky-specific contracts
(`SkyEscrow`, `SkyEscrowFactory`, `SkyWithdrawalExecutor`). The wallet also assumes one DAI balance
worth $1: `WALLET_TOKEN_SYMBOL = "DAI"` and `resolveAssetConstants` returns only DAI at price 1.0.
The profile's `assets` list only names and orders deployment rows, so it cannot list a new asset. A
second vault therefore costs a wallet release and new contracts.

### Key Decisions

- **Each position is a separate private balance on its own bridge.** Moves go through Main, as
  Savings moves do. Governs R5, R6. (session-settled: user-directed — chosen over one blended
  balance: it reuses the Savings model and keeps each asset's value separate)
- **The manifest says what exists, and the profile allowlists what the wallet shows.** Governs
  R1–R4. (session-settled: user-approved — chosen over a profile-only list and a code-only list: a
  deployment adds an asset, and zk.money still decides what users see)
- **Config per instance, code per kind.** A new vault of a supported kind is a deployment plus
  config. A new kind of asset is new code. Governs R3, R9. (session-settled: user-approved — chosen
  over code per vault and a fully generic route engine: it keeps contracts auditable and still
  avoids per-vault work)
- **Sky Savings stays as it is.** Its contracts, feature and flows do not change. The wallet shows
  Sky through the new asset list. Governs R12, R13. (session-settled: user-directed — chosen over
  porting Sky onto the generic escrow: Sky is live and holds funds)
- **No withdrawal queues or cooldown exits.** Only vaults with instant ERC-4626 exits fit. Governs
  R10. (session-settled: user-directed — chosen over supporting async exits: queues add a pending
  state the wallet does not have)
- **The wallet keeps DAI as Main.** Removing DAI from the wallet is deferred. New contracts take
  Main's asset as a parameter and do not name DAI. Governs R11. (session-settled: user-directed —
  chosen over a wallet-wide Main-asset refactor: DAI is in names, fees, tips, paylinks and requests,
  and the cost is large)
- **First release: framework, Sky through it, and one Morpho vault. ETH follows soon after.**
  (session-settled: user-directed — chosen over framework only and over shipping ETH first)

---

### Design Options

All three options share the config model (R1–R4), positions (R5–R8) and Sky's unchanged path. They
differ only in the L1 contract that turns Main's asset into a position's asset, and back.

```mermaid
flowchart TB
  M[Oxide manifest features: fea-vault-id, fea-token-id] --> W[Wallet asset list]
  P[zk.money profile allowlist: order, name, curator, risk text] --> W
  W --> H[Home and Savings rows]
  W --> MV[Move sheet: Main to position, position to Main]
  MV --> E[L1 move contract: design A, B or C]
```

#### Design A — one position escrow with a fixed pipeline (recommended)

One escrow and factory, `PositionEscrow`, generalize `SkyEscrow`. Each instance runs a fixed
two-stage pipeline: a **conversion** from Main's asset to the position's underlying, then an
optional **ERC-4626 wrap**. The conversion is an enum: `None`, `DaiUsds`, `Psm` (with `sellGem`
added), and `UniswapV3` with a minimum output from a Chainlink bound. A Morpho USDS vault is
`DaiUsds` plus a wrap. A Morpho USDC vault is `Psm` plus a wrap. ETH is `UniswapV3` and no wrap,
into a WETH bridge. The flow is the Sky flow: the burn releases into the escrow address, and an L1
operation runs the escrow. The escrow deposits into the destination portal and keeps
`recoverERC20`/`recoverETH` for a failed step.

- **For:** small, fixed code to audit. One contract covers sync vaults and ETH. It matches Sky's
  proven flow and its recovery. A new vault of a known conversion is a deployment.
- **Against:** a new conversion (for example Curve) is a contract change. Each move pays two relayer
  tips, one for the release and one for the escrow operation.

#### Design B — one route escrow that runs adapter steps

One escrow runs a list of steps from oxide's adapters (`CoreAdapter`, `CurveAdapter`,
`MakerPsmAdapter`, `UniswapV3Adapter`, `WethAdapter`), as `MultiStepExecutor` does, and ends with a
portal deposit. The wallet builds the route. The burn commits to the route's hash.

- **For:** the most generic option. A new path, such as a crvUSD vault through Curve, needs no new
  contract when an adapter exists. One audit target.
- **Against:** the largest audit surface, because routes are arbitrary step lists. The escrow needs
  an adapter allowlist to stay safe. The wallet must build routes and minimum outputs, and the
  relayer must simulate them. Oxide has no ERC-4626 step at the pin, so vaults still need a new
  adapter. Design A's fixed pipeline already covers every vault in scope, so this generality buys
  nothing yet.

#### Design C — converting executors, with no escrow

A withdraw-and-execute executor, shaped like `MigrationExecutor`, converts and deposits into the
destination portal inside the release transaction. There is one executor per position.

- **For:** one L1 transaction, one tip and no clone deployment, so moves are cheaper and faster.
- **Against:** a withdrawal cannot change its executor or payload, because the L2 message commits to
  them. If the conversion or deposit reverts for good, the funds have no exit. Examples are a vault
  at its supply cap, a paused vault, or a swap below its minimum output. Oxide's migration README
  states this, and for this reason the wallet does not use `MigrationExecutor` for withdrawals.
  Swaps make this risk constant, so design C does not suit ETH.

#### Comparison

| Criterion                            | A: position escrow          | B: route escrow              | C: converting executor              |
| ------------------------------------ | --------------------------- | ---------------------------- | ----------------------------------- |
| New sync vault of a known conversion | deployment + config         | deployment + config          | deployment + config                 |
| New conversion kind                  | contract change             | config, if an adapter exists | contract change                     |
| ETH swap                             | yes, `UniswapV3` conversion | yes, route                   | unsafe: no exit when a swap reverts |
| Recovery of a failed step            | escrow recovery, as Sky     | escrow recovery              | none                                |
| Relayer tips per move                | two                         | two                          | one                                 |
| Audit surface                        | small and fixed             | large and open               | small, one per position             |
| Wallet route building                | none                        | routes and minimum outputs   | none                                |

**Recommendation:** design A. It covers the first release, ETH and every vault in scope with one
fixed contract, and it keeps Sky's recovery model. Design B becomes worth its cost only when the
team wants conversions that design A's enum cannot express. Design C can return later as a fast path
for conversions that cannot fail, if two tips prove too costly.

---

### Requirements

**Asset list and config**

- R1. The wallet finds every position from the pinned deployment's manifest features. It reads no
  portal, token or factory constant from code.
- R2. The wallet shows a position only when the zk.money profile allowlists it. The profile is the
  one place for order, display name, curator and risk text.
- R3. A position's kind (sync vault or token) selects the wallet code that runs it. Its manifest
  feature supplies every address.
- R4. A position that the profile allowlists but the manifest lacks does not show, and the wallet
  reports the mismatch as a config error.

**Positions and moves**

- R5. Each position shows as its own private balance, valued in USD.
- R6. A user moves funds from Main into a position and from a position back to Main. A move between
  two positions is two moves.
- R7. A move shows its fees before the user confirms. The fees include both relayer tips (with
  design A or B).
- R8. A move that waits on L1 conditions shows as delayed and recoverable, never as failed. One
  example is a Morpho exit when the vault's markets are fully borrowed.

**Contracts**

- R9. A new sync vault of a supported conversion needs only a deployment, a manifest feature and a
  profile entry.
- R10. Only vaults with instant ERC-4626 deposits and exits are in scope.
- R11. New contracts take Main's asset as a parameter and pay tips in it. They do not name DAI.

**Sky compatibility**

- R12. Sky Savings keeps its contracts, feature (`fea-sky-<tag>`) and move flows.
- R13. The wallet shows Sky Savings in the same asset list as other positions.

**ETH (the release after the first)**

- R14. A user holds ETH as a position on a WETH bridge and moves funds between Main and ETH.
- R15. The wallet shows the ETH balance in USD from a price feed.

---

### Key Flows

- F1. Move from Main into a vault
  - **Trigger:** the user picks a vault position and an amount.
  - **Steps:** the wallet shows the fees. The user burns on Main into the move contract. The relayer
    releases the withdrawal and runs the conversion and deposit. The wallet claims the deposit on
    the vault's bridge.
  - **Outcome:** the vault balance grows, and Main shrinks by the amount plus fees.
  - **Covers:** R6, R7, R9
- F2. Move from a vault back to Main
  - **Trigger:** the user picks a vault position and an amount.
  - **Steps:** the user burns shares on the vault's bridge. The relayer releases them and redeems to
    Main's asset. The move contract deposits into Main.
  - **Outcome:** Main grows. A redeem that cannot run yet leaves the move delayed per R8.
  - **Covers:** R6, R8
- F3. Move between Main and ETH
  - **Trigger:** the user picks ETH and an amount, in either direction.
  - **Steps:** as F1 or F2, with a swap in place of the vault deposit or redeem.
  - **Outcome:** the ETH or Main balance grows. A swap below its minimum output leaves the funds
    recoverable.
  - **Covers:** R6, R14
- F4. Add a vault
  - **Trigger:** BD picks a sync vault of a supported conversion.
  - **Steps:** oxide deploys its bridge and move contract and lists a manifest feature. zk.money
    adds a profile entry.
  - **Outcome:** the vault shows in the wallet with no wallet release.
  - **Covers:** R1, R2, R9

### Acceptance Examples

- AE1. **Covers R2, R4.** Given a manifest with a Morpho feature that the profile does not list, the
  wallet does not show it. Given a profile entry with no manifest feature, the wallet does not show
  it and logs a config error.
- AE2. **Covers R8.** Given a Morpho vault whose markets are fully borrowed, when the user moves
  out, the move shows as delayed. It completes when liquidity returns, with no new action from the
  user.
- AE3. **Covers R14.** Given an ETH price move beyond the swap bound, when the move contract runs,
  the swap does not complete. The funds stay recoverable, and the wallet does not show the move as
  failed.
- AE4. **Covers R12, R13.** Given a user with Savings funds before the release, after the release
  the same balance shows in the asset list, and stake and unstake work as before.

---

### Scope Boundaries

**Deferred for later**

- Removing DAI as Main across the wallet.
- Depositing from L1 directly into a position.
- Conversions beyond design A's enum, such as Curve routes.
- Native ETH deposits to a SIPA. Today that ETH is stray funds with `recoverETH` as its only exit.

**Outside this product's identity**

- Vaults with withdrawal queues or cooldowns, for example a protocol-level exit from syrupUSDC or
  sUSDe.
- Permissioned real-world-asset funds.
- A delisting flow for an asset that users still hold. The team does not delist such assets.

### Dependencies / Assumptions

- Oxide adds the move contract for the chosen design, `sellGem` on its PSM interface for USDC
  vaults, and a WETH bridge.
- The relayer accepts each vault's share token and WETH as payout tokens. It prices USD tokens and
  ERC-4626 shares of USD tokens today, and it cannot price WETH.
- BD chooses the first Morpho vault from the USDS and USDC vaults. Both fit design A.
- Morpho vaults expose no on-chain rate, so the wallet derives the yield from share-price history or
  Morpho's API.

### Success Criteria

- A second Morpho vault ships with no wallet release.
- Sky Savings behaves the same as before the release.
- The number of users who hold a Savings or Morpho position grows after launch.

### Outstanding Questions

**Resolve Before Planning**

- Design A was chosen on 2026-11-03.

**Deferred to Planning**

- Whether the yield for a Morpho position comes from share-price history or from Morpho's API.
- Which Morpho vault ships first.
- The swap bound for ETH moves, starting from `SwapEscrow`'s `ETH_MAX_SLIPPAGE_BPS = 200`.
- Whether a vault exit redeems in the executor, as `SkyWithdrawalExecutor` does, or in the escrow.

### Sources / Research

- `packages/core/src/constants/index.ts:483` `WALLET_TOKEN_SYMBOL = "DAI"`, and `:503`
  `WITHDRAW_RELAYER_TIP` of 0.1 DAI.
- `packages/front-core/src/utils/constants.ts:13-36` `resolveAssetConstants` returns DAI at price
  1.0.
- `packages/config-client/src/schema.ts:130-146` the profile `assets` list names and orders rows
  only.
- `packages/front-core/src/core/services/savings/savingsDeployment.ts:18` `SKY_ROLES`, and
  `packages/web-wallet/src/features/savings/savingsGateway.ts:98-122` `getSkySavings`.
- `docs/bridge/savings-moves.md` how the Sky feature binds bridges by role.
- `packages/front-core/src/oxide/sipaFunding.ts:23-29` SIPA ETH is stray funds.
- oxide@3b5e1f7c `l1-contracts/src/periphery/experiments/sky/SkyEscrow.sol:110-112` the stake path.
  Only the `DaiUsds` conversion and the three-argument sUSDS `deposit` are Sky-specific.
- oxide@3b5e1f7c `l1-contracts/src/periphery/EscrowFactoryBase.sol:9` the `DAI` immutable.
- oxide@3b5e1f7c `l1-contracts/src/periphery/interfaces/IMakerPsm.sol:22` `buyGem`, with no
  `sellGem`.
- oxide@3b5e1f7c `l1-contracts/src/core/OxidePortal.sol:28` `UNDERLYING` is any ERC-20, so a WETH
  bridge is a deployment.
- oxide@3b5e1f7c `l1-contracts/src/periphery/migration/README.md` a withdrawal cannot change its
  executor, so a reverting executor strands it.
- oxide@3b5e1f7c `l1-contracts/src/periphery/swap_on_withdraw_feature/SwapEscrow.sol:143-178` the
  existing DAI/USDC to ETH swap routes.
- oxide@3b5e1f7c `engineering-design-docs/relayer.md:76` relayer payout pricing.
