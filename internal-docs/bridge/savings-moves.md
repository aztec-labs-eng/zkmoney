---
title: Savings moves
---

# Savings moves

A Savings move carries funds between Main (the DAI bridge) and Savings (the sUSDS bridge). It runs on the deployment's `MultiStepExecutor`, which releases the burn and deposits into the other bridge in one L1 call. A move in burns zk-DAI and lands zk-sUSDS; a move out burns zk-sUSDS and lands zk-DAI. The burn, its record and its release are the ones in [Withdrawals](withdrawals.md#the-burn); this page covers where Savings is found, what a move costs and who receives it.

## Where Savings is found

Both bridges are rows of the pinned deployment. The config profile's `portals.savings` names each vault: its id, its portal, its base's portal and its `conversion`, `DaiUsds` for Sky. A manifest vault feature (project `position`) of the same id supplies its bridges instead. `@obsidion/core/oxide` reads each as a holding (`deploymentHoldings`): its id, its base and held bridges, its terms, its conversion and the deployment's executor. A vault whose adapters the executor lacks is rejected with its reason: Sky needs `erc4626`, `skyConverter` and `portalDeposit`. The profile's `holdings` list names the holdings the account sees, in order (`holdingCatalog`); without the list, none show. Shares the account already holds of an unlisted holding can still move out. Both bridges sign through the deployment's one fleet, each request under its own portal's domain (see [Withdrawals](withdrawals.md#the-burn)).

On a fresh device the replay (`replayMoves.ts`) rebuilds each move from the account's burns whose recovery memo names a vault move and which pay the executor; a burn it cannot place is counted and logged. A rebuilt move has no burn record, so its settle pass reads its release's time from the release's L1 block. An upgraded device rebuilds its moves the same way: an older build's saved moves of this rollup are not read. The moves store's first open converts only the retired rollup's moves an older build's historic import carried into the active database (`storageMigrations/savingsMoves.ts`), since no replay here rebuilds them and an unfinished one marks funds the old version still holds.

Older builds ran Sky moves through a single-use escrow per move. The replay doesn't rebuild those moves: on a fresh device a move in's burn shows as a plain withdrawal and a move out's shows nowhere, since the withdrawal rescan does not read the sUSDS token, and Earned is unknown for shares whose cost they set. The moves store's version 4 migration (`storageMigrations/escrowMoves.ts`) ends a stored one that never settled as failed.

## Which run and deposit are the move's

Anyone can deposit to the move's public recipient commitment on the destination portal, or submit the move's release in a transaction of their own, since `OxidePortal.withdraw` is permissionless. Only the release itself, the source portal's `WithdrawalOrRefund` for the burn's withdrawal id, belongs to the burn, so the release anchors the move (ZKM-2143, ZKM-1969). The settle pass reads the release first and keeps its log in the record (`releasedIn`). Until the search reaches the release, nothing L1 shows is the move's.

The source portal pays the release to the `MultiStepExecutor` and calls it just before it logs the release, so the executor's work for the withdrawal is what the release's transaction logs between that payment and the release. Nothing outside that call is the move's: anyone can deposit to the commitment or log a vault event around it, and anyone can call the executor's `recover` with a portal of their own, which logs `Recovered` for any withdrawal. The move's deposit is the last deposit to the commitment inside the call, on the destination portal its holding's route names, and `assets` is the vault's last event there before it. A call without that deposit is a recovery only when the executor paid the whole release on to one address and logged nothing else, as `recover` has it do, and `Recovered` names that address right after the release. A route's call always logs more, so a forged `Recovered` never closes a move, even when a lagging node leaves the run's deposit out of a read or the deployment no longer serves a swap's destination.

A reorg can move the release. While the search range still covers the release's block, the pass reads it again, and until the route runs a release seen at a new place replaces the old one.

Builds whose moves store is at version 2 or earlier took the first run and deposit L1 showed. The store's version 3 migration (`storageMigrations/unboundMoves.ts`) sends a move that was still searching back to its burn, and flags a move with a deposit to `rebind`. The replay pass reads each flagged move again from its burn. A read that falls short of the release, as a lagging node's can, leaves the move flagged for the next replay. Once a read reaches the release, the move takes what L1 shows if it binds a different deposit, and otherwise keeps what it held, its end time included. The settle pass claims nothing for a flagged move until then.

## What a move pays

A move pays the deployment's fee jar a fixed fee, `MOVE_FEE_USD` (0.13 of a dollar), and no relayer tip. The fee comes off the burn in the burned token before the route runs: 0.13 DAI moving in, and moving out the vault's shares worth it at their price now, rounded up (`moveFee`). A deployment without a fee jar refuses the move with `config.invalid`. Its quote's `burnOut` values a move out's whole burn, so the sheet's L1 fee row includes the fee. An amount that cannot cover the fee is refused with what it comes to (`move.tipsExceedAmount`).

The burn's own batch requests its release from aztec-relay, and the request's cost comes off the account's sponsored allowance. Its gas limit is the measured one for a move between mainnet DAI and the sUSDS or the steakUSDC vault (`SAVINGS_ENTRY`, `SAVINGS_EXIT`, `STEAKUSDC_ENTRY`, `STEAKUSDC_EXIT`) and for a swap between those two vaults (`SWAP_SUSDS_TO_STEAKUSDC`, `SWAP_STEAKUSDC_TO_SUSDS`), each only when the route runs exactly the measured calls. Any other mainnet route takes the cap. On other chains the vaults are stand-ins, so there a move takes the sUSDS limits and a swap takes the larger of the two swap limits. Before the passkey prompt the wallet refuses a move whose request the allowance cannot pay: `sponsorship.allowanceExhausted` when it costs more than what is left, and `sponsorship.feesTooHigh` when it costs more than the rail's whole allowance. The request and the burn's finalization data are kept on the burn's withdrawal record, which the move names.

## Swapping between vaults

A swap moves a holding's shares straight into another holding in one burn, without passing through Main. The wallet's screens call it a switch. Both holdings must run through one `MultiStepExecutor` on one chain, and any other pair is refused with `move.noVaultSwap`. The engine starts one with `Moves.vaultSwap(fromId, toId, amount, …)`, and the sandbox with `pnpm holdings swap --from <id> --into <id> --amount <n>`. A swap into a holding the profile does not list is refused with `move.exitOnly`.

**Route.** The sdk's `compileVaultSwap` runs the source's steps out, then the destination's steps in: the source vault's redeem, its conversion to the base's token, the destination's conversion to its vault's asset, the destination vault's deposit, and a portal deposit into the destination's held bridge. When the two vaults hold one asset, both conversions are skipped. The burn's recovery data takes up to seven chunks (a USDC vault into a USDS vault), the most a route's burn may emit (`MOVE_RECOVERY_CHUNKS`). A route that needs more chunks is refused with `move.routeTooLong` before any L1 read.

**Quote.** `quoteVaultSwap` prices the fee in the source's shares, as a move out does, and simulates the route to set a floor for each step that returns a token: the redeem, the source's conversion, what the destination vault takes in, and the destination's shares. The simulation alone says whether a swap runs: a reverting route is refused with `move.routeUnread`.

**Record.** A swap is a move record with `direction: "out"`, `holdingId` naming the source and `intoHoldingId` naming the destination. Its deposit lands in the destination's held portal. On a swap, the quote's `conversionOut` is what the destination vault takes in, `expectedOut` and `minOut` are the destination's shares, and `quote.out` keeps the two floors on the way out. Once this build opens the moves store, an older build refuses it.

**Settling and recovery.** The settle pass reads the destination vault's `Deposit` event before the portal deposit in the release's transaction as `assets`, and claims the deposit at the destination's held bridge. A stuck swap's recovery pays the source's shares on L1. On a fresh device, the replay finds the burn on the source's held bridge and asks the rail's swap port which holding it lands in.

**Earned.** The source's ledger takes a swap out at average cost once its burn is mined. The destination's ledger takes it in once its deposit is claimed, at what the destination vault took in, so Earned restarts at the swap. Funds on their way count in Savings at the destination's price. The Savings CSV lists no swap, because its funds never leave Savings.

## Recovery

A recovered move out or swap out of Savings pays sUSDS shares on L1 to the recovery address.

**Late release.** A move goes late an hour after its burn is proven (a replayed move: after its burn). Its sheet then offers to send the release yourself or to recover. A relayer may still win; the loser reverts. Only a move an older build burned with a relayer tip pays one to whoever sends its release.
