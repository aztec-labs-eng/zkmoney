---
title: Savings moves
---

# Savings moves

A Savings move carries funds between Main (the DAI bridge) and Savings (the sUSDS bridge). It runs on the deployment's `MultiStepExecutor`, which releases the burn and deposits into the other bridge in one L1 call. A move in burns zk-DAI and lands zk-sUSDS; a move out burns zk-sUSDS and lands zk-DAI. The burn, its record and its release are the ones in [Withdrawals](withdrawals.md#the-burn); this page covers where Savings is found, what a move costs and who receives it.

## Where Savings is found

Both bridges are rows of the pinned deployment. The config profile's `portals.savings` names each vault: its id, its portal, its base's portal and its `conversion`, `DaiUsds` for Sky. A manifest vault feature (project `position`) of the same id supplies its bridges instead. `@obsidion/core/oxide` reads each as a holding (`deploymentHoldings`): its id, its base and held bridges, its terms, its conversion and the deployment's executor. A vault whose adapters the executor lacks is rejected with its reason: Sky needs `erc4626`, `skyConverter` and `portalDeposit`. The profile's `holdings` list names the holdings the account sees, in order (`holdingCatalog`); without the list, none show. Shares the account already holds of an unlisted holding can still move out. Both bridges sign through the deployment's one fleet, each request under its own portal's domain (see [Withdrawals](withdrawals.md#the-burn)).

On a fresh device the replay (`replayMoves.ts`) rebuilds each move from the account's burns whose recovery memo names a vault move and which pay the executor; a burn it cannot place is counted and logged. A rebuilt move has no burn record, so its settle pass reads its release's time from the release's L1 block. An upgraded device rebuilds its moves the same way: an older build's saved moves of this rollup are not read. The moves store's first open converts only the retired rollup's moves an older build's historic import carried into the active database (`storageMigrations/savingsMoves.ts`), since no replay here rebuilds them and an unfinished one marks funds the old version still holds.

Older builds ran Sky moves through a single-use escrow per move, which made the deposit in a transaction of its own after the release. That deposit counts in no balance until a device claims it, so the replay rebuilds these moves too. The burn's memo gives the nonce and the commitment, its payload gives the escrow (`readSkyEscrowMove`), and the deposit's secret derives from the nonce under the escrow's own label (`deriveSkyEscrowSalts`). The move's run is the escrow's first `SkyEscrowExecuted` after the release, and its deposit is the last to the commitment before that log in the same transaction. The replay saves only a move whose escrow ran or gave its DAI back, since the wallet has no code to run or recover an escrow. An escrow with no code did neither, so its burn is skipped on that one read; for any other the replay searches up to the L1 head. A skipped burn is read again in the next session. Until then a fresh device shows a move in's burn as a plain withdrawal to the escrow, and a move out's nowhere, since the withdrawal rescan does not read the sUSDS token. The moves store's version 4 migration (`storageMigrations/escrowMoves.ts`) ends a stored one that never settled as failed, and the replay reopens it the same way.

## Which run and deposit are the move's

Anyone can deposit to the move's public recipient commitment on the destination portal, or submit the move's release in a transaction of their own, since `OxidePortal.withdraw` is permissionless. Only the release itself, the source portal's `WithdrawalOrRefund` for the burn's withdrawal id, belongs to the burn, so the release anchors the move (ZKM-2143, ZKM-1969). The settle pass reads the release first and keeps its log in the record (`releasedIn`). Until the search reaches the release, nothing L1 shows is the move's.

The source portal pays the release to the `MultiStepExecutor` and calls it just before it logs the release, so the executor's work for the withdrawal is what the release's transaction logs between that payment and the release. Nothing outside that call is the move's: anyone can deposit to the commitment or log a vault event around it, and anyone can call the executor's `recover` with a portal of their own, which logs `Recovered` for any withdrawal. The move's deposit is the last deposit to the commitment inside the call, on the destination portal its holding's route names, and `assets` is the vault's last event there before it. A call without that deposit is a recovery only when the executor paid the whole release on to one address and logged nothing else, as `recover` has it do, and `Recovered` names that address right after the release. A route's call always logs more, so a forged `Recovered` never closes a move, even when a lagging node leaves the run's deposit out of a read or the deployment no longer serves a swap's destination.

A reorg can move the release. While the search range still covers the release's block, the pass reads it again, and until the route runs a release seen at a new place replaces the old one.

Builds whose moves store is at version 2 or earlier took the first run and deposit L1 showed. The store's version 3 migration (`storageMigrations/unboundMoves.ts`) sends a move that was still searching back to its burn, and flags a move with a deposit to `rebind`. The replay pass reads each flagged move again from its burn. A read that falls short of the release, as a lagging node's can, leaves the move flagged for the next replay. Once a read reaches the release, the move takes what L1 shows if it binds a different deposit, and otherwise keeps what it held, its end time included. The settle pass claims nothing for a flagged move until then.

## What a move pays

A move pays one relayer tip and no protocol fee. The tip comes off the burn in the burned token, DAI moving in and shares moving out, before the route runs. Its quote's `burnOut` values a move out's whole burn, so the sheet's L1 fee row includes the tip. An amount that cannot cover the tip is refused with what it comes to (`move.tipsExceedAmount`).

## Swapping between vaults

A swap moves a holding's shares straight into another holding in one burn, without passing through Main. The wallet's screens call it a switch. Both holdings must run through one `MultiStepExecutor` on one chain, and any other pair is refused with `move.noVaultSwap`. The engine starts one with `Moves.vaultSwap(fromId, toId, amount, …)`, and the sandbox with `pnpm holdings swap --from <id> --into <id> --amount <n>`. A swap into a holding the profile does not list is refused with `move.exitOnly`.

**Route.** The sdk's `compileVaultSwap` runs the source's steps out, then the destination's steps in: the source vault's redeem, its conversion to the base's token, the destination's conversion to its vault's asset, the destination vault's deposit, and a portal deposit into the destination's held bridge. When the two vaults hold one asset, both conversions are skipped. The burn's recovery data takes up to seven chunks (a USDC vault into a USDS vault), so the Claim FPC's per-call withdraw budget is priced at seven (`MAX_WITHDRAWAL_RECOVERY_CHUNKS`). A route that needs more chunks is refused with `move.routeTooLong` before any L1 read.

**Quote.** `quoteVaultSwap` prices the relayer tip in the source's shares, as a move out does, and simulates the route to set a floor for each step that returns a token: the redeem, the source's conversion, what the destination vault takes in, and the destination's shares. The simulation alone says whether a swap runs: a reverting route is refused with `move.routeUnread`.

**Record.** A swap is a move record with `direction: "out"`, `holdingId` naming the source and `intoHoldingId` naming the destination. Its deposit lands in the destination's held portal. On a swap, the quote's `conversionOut` is what the destination vault takes in, `expectedOut` and `minOut` are the destination's shares, and `quote.out` keeps the two floors on the way out. Once this build opens the moves store, an older build refuses it.

**Settling and recovery.** The settle pass reads the destination vault's `Deposit` event before the portal deposit in the release's transaction as `assets`, and claims the deposit at the destination's held bridge. A stuck swap's recovery pays the source's shares on L1. On a fresh device, the replay finds the burn on the source's held bridge and asks the rail's swap port which holding it lands in.

**Earned.** The source's ledger takes a swap out at average cost once its burn is mined. The destination's ledger takes it in once its deposit is claimed, at what the destination vault took in, so Earned restarts at the swap. Funds on their way count in Savings at the destination's price. The Savings CSV lists no swap, because its funds never leave Savings.

## Recovery

A recovered move out or swap out of Savings pays sUSDS shares on L1 to the recovery address.

**Late release.** A move goes late an hour after its burn is proven (a replayed move: after its burn). Its sheet then offers to send the release yourself, for the tip, or to recover. On desktop the tip goes to the deployment's fee jar: the helper page picks its wallet after the call is built, and a tip to the user's own account would publish it. The relayer may still win; the loser reverts.
