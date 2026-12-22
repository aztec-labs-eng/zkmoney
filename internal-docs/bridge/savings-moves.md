---
title: Savings moves
---

# Savings moves

A Savings move carries funds between Main (the DAI bridge) and Savings (the sUSDS bridge). It is a withdrawal from the source bridge into a Sky escrow, which the relayer then runs to deposit into the other bridge. Where the deployment's `MultiStepExecutor` can run Savings' steps, new moves run on it instead ([Savings on the executor](#savings-on-the-executor)). A move in burns zk-DAI and lands zk-sUSDS; a move out burns zk-sUSDS and lands zk-DAI. The burn, its record and its release are the ones in [Withdrawals](withdrawals.md#the-burn); this page covers where Savings is found, what a move costs and who receives it.

## Where Savings is found

Both bridges are rows of the pinned deployment, and oxide lists Sky savings as a feature of it: a `features` entry `fea-sky-<tag>` with project `sky`, the bridges it binds by role (`sUsds`, and `dai` for the DAI bridge an unstake deposits into) and its contracts, the `SkyEscrowFactory` and the `SkyWithdrawalExecutor`. `@obsidion/core/oxide` reads each feature as a holding (`deploymentHoldings`): its id, its rail (`skyEscrow`), its base bridge (`dai`), its held bridge (`sUsds`), the factory and the executor. The config profile's `holdings` list names the holdings the account sees, in order (`holdingCatalog`). A profile without the list shows the deployment's first Sky feature, when it is usable and its `dai` bridge is the pinned one (`pinnedHoldings`). An empty list shows none. Shares the account already holds of an unlisted holding can still move out. Adding the feature to a deployment needs no wallet release. A profile with `portals` offers these savings only when `portals.savings` names the feature's id and portals.

Before a move's quote, the Sky escrow port (front-core `skyEscrowRoutes.ts`) reads the holding's route on L1: the factory's `DAI_PORTAL()` and `SUSDS_PORTAL()`, and the portal each executor serves. It refuses with `move.routeMismatch` unless they are the base and held bridges' portals, so a misconfigured feature never burns into an escrow that deposits elsewhere. Both bridges sign through the deployment's one fleet, each request under its own portal's domain (see [Withdrawals](withdrawals.md#the-burn)).

An escrow move belongs to the holding whose factory made its escrow. On a fresh device the replay (`replayMoves.ts`) rebuilds each move from the account's burns whose recovery memo names a listed holding's factory; a burn it cannot place is counted and logged. A rebuilt move has no burn record, so its settle pass reads its release's time from the release's L1 block, and an escrow nobody ran offers its run as it does on the device that moved. An upgraded device rebuilds its moves the same way: an older build's saved moves of this rollup are not read. The moves store's first open converts only the retired rollup's moves an older build's historic import carried into the active database (`storageMigrations/savingsMoves.ts`), since no replay here rebuilds them and an unfinished one marks funds the old version still holds.

## Which run and deposit are the move's

Anyone can fund and run a move's Sky escrow, any number of times, deposit to the move's public recipient commitment on the destination portal, or submit the move's release in a transaction of their own, since `OxidePortal.withdraw` is permissionless. Only the release itself, the source portal's `WithdrawalOrRefund` for the burn's withdrawal id, belongs to the burn, so the release anchors the move (ZKM-2143, ZKM-1969). The settle pass reads the release first and keeps its log in the record (`releasedIn`). Until the search reaches the release, nothing L1 shows is the move's.

- **Sky escrow rail.** Neither Sky executor runs the escrow; both only pay it DAI. So the move's run is the escrow's first `SkyEscrowExecuted` logged after the release's log, and its deposit is the last portal deposit to the commitment that the run's transaction logs before the run's own log. A run logged before the release, even one in the release's own transaction, ran on someone else's DAI. A recovery of the move's token logged after the release and before that run is the move's outcome instead.
- **Executor rail.** The source portal pays the release to the `MultiStepExecutor` and calls it just before it logs the release, so the executor's work for the withdrawal is what the release's transaction logs between that payment and the release. Nothing outside that call is the move's: anyone can deposit to the commitment or log a vault event around it, and anyone can call the executor's `recover` with a portal of their own, which logs `Recovered` for any withdrawal. The move's deposit is the last deposit to the commitment inside the call, on the portal the record names as its destination, and `assets` is the vault's last event there before it. A call without that deposit is a recovery only when the executor paid the whole release on to one address and logged nothing else, as `recover` has it do, and `Recovered` names that address right after the release. A route's call always logs more, so a forged `Recovered` never closes a move, even when a lagging node leaves the run's deposit out of a read or the deployment no longer serves a swap's destination.

A reorg can move the release. While the search range still covers the release's block, the pass reads it again, and until the route runs a release seen at a new place replaces the old one.

Builds whose moves store is at version 2 or earlier took the first run and deposit L1 showed. The store's version 3 migration (`storageMigrations/unboundMoves.ts`) sends a move that was still searching back to its burn, and flags a move with a deposit to `rebind`. The replay pass reads each flagged move again from its burn. A read that falls short of the release, as a lagging node's can, leaves the move flagged for the next replay. Once a read reaches the release, the move takes what L1 shows if it binds a different deposit, and otherwise keeps what it held, its end time included. The settle pass claims nothing for a flagged move until then.

## What a move pays

An escrow move pays three amounts, all in DAI. The port's `quote` prices them on L1 before the burn:

- **Protocol fee** (`withdrawalFee`): what the source bridge's withdrawal executor takes from the release, for its beneficiary (`feeBeneficiary`). See [Where the fee goes](#where-the-fee-goes).
- **Release tip**: what the release pays the relayer that finalizes it on L1, net of the source's withdrawal subsidy.
- **Escrow tip**: what the escrow pays whoever runs it.

The burn's DAI value is the amount on a move in and the shares' redemption value on a move out. The release leaves `value - withdrawalFee - releaseTip` at the escrow, the run takes the escrow tip from it, and the destination receives the rest (`conversionOut`). The move sheet shows `value - conversionOut` as its L1 fee row, says how much of it is the protocol fee and who receives it ("Includes a $0.10 protocol fee paid to 0x…"), and shows what the destination receives. An amount that cannot cover the fees is refused with what they come to (`move.tipsExceedAmount`).

A move on the executor pays one relayer tip and no protocol fee. The tip comes off the burn in the burned token, DAI moving in and shares moving out, before the route runs. Its quote's `burnOut` values a move out's whole burn, so the sheet's L1 fee row includes the tip.

## Where the fee goes

The route reads the source bridge's executor through the sdk's `WithdrawalExecutor` model and checks it serves the source portal.

- **Move in.** The release runs through Main's `PlainWithdrawalExecutor`, which extends oxide's `FeeChargingExecutorBase`. It takes `FEE` in DAI from the release and sends it to `BENEFICIARY`: the FPCFunder, or on the sandbox the stand-in anvil account 1 at 0.1 DAI (see [Executor fee and beneficiary](withdrawals.md#executor-fee-and-beneficiary)).
- **Move out.** The release runs through the Sky feature's `SkyWithdrawalExecutor` (oxide `l1-contracts/src/periphery/experiments/sky/SkyWithdrawalExecutor.sol`), which serves the sUSDS Portal beside the bridge's own `PlainWithdrawalExecutor`. The burn names it through the sdk's `escrow.executor` option, and the move's record keeps it. It does not extend `FeeChargingExecutorBase` and has no `FEE` or `BENEFICIARY`: it redeems the shares to DAI, pays the release tip and sends the rest on. The model types it as a `FeeFreeExecutor` with `fee: 0n`, so a move out pays no protocol fee. The wallet reads no fee off it. An sdk test pins the Sky executor's whole interface, so a fee added to oxide's contract under any name fails that test, and the model must then read it before a move out can charge it.

The executor's terms and its subsidy are immutables: the route read carries them, and every quote of the route reuses them.

## Tips

An escrow move's two tips are paid in DAI. A move out's release pays its tip after the Sky executor redeems the shares, so sUSDS's vault rate never prices a tip. Both quotes value DAI at one USD:

- `quoteSkyReleaseTip` prices through the tip seam (`tipQuote.ts`) at `SKY_TIP_TOKEN`. It prices the release's measured gas (`SKY_RELEASE_GAS`; a move out's release adds the redeem and the conversion) at the relayer's quote price, adds the wallet's margin, and nets the source's withdrawal subsidy with `netOfSubsidy`. Each release nets the subsidy of the executor it runs through, read from the executor's `SUBSIDY` (sdk `readExecutorSubsidy`): Main's DAI subsidy on a move in, the Sky executor's own on a move out, which also pays in DAI. The front-core quote takes the netted tip as it is and subtracts no subsidy itself.
- `quoteSkyEscrowTip` simulates the relayer's exact run of the escrow, funded with `escrowFunding`, and prices its gas with `RoutedPriceOracle`.

The release tip reads the ETH/USD price from the subsidy's `PRICE_FEED`, and the escrow tip from the chain's canonical feed. A stale or non-positive answer fails the quote, and no fixed tip replaces it.

## Swapping between vaults

A swap moves a holding's shares straight into another holding in one burn, without passing through Main. The wallet's screens call it a switch. Both holdings must run on the executor rail, through one `MultiStepExecutor` on one chain; Savings swaps there through its executor view ([Savings on the executor](#savings-on-the-executor)), and any other pair is refused with `move.noVaultSwap`. The engine starts one with `Moves.vaultSwap(fromId, toId, amount, …)`, and the sandbox with `pnpm holdings swap --from <id> --into <id> --amount <n>`. A swap into a holding the profile does not list is refused with `move.exitOnly`.

**Route.** The sdk's `compileVaultSwap` runs the source's steps out, then the destination's steps in: the source vault's redeem, its conversion to the base's token, the destination's conversion to its vault's asset, the destination vault's deposit, and a portal deposit into the destination's held bridge. When the two vaults hold one asset, both conversions are skipped. The burn's recovery data takes up to seven chunks (a USDC vault into a USDS vault), so the Claim FPC's per-call withdraw budget is priced at seven (`MAX_WITHDRAWAL_RECOVERY_CHUNKS`). A route that needs more chunks is refused with `move.routeTooLong` before any L1 read.

**Quote.** `quoteVaultSwap` prices the relayer tip in the source's shares, as a move out does, and simulates the route to set a floor for each step that returns a token: the redeem, the source's conversion, what the destination vault takes in, and the destination's shares. The simulation alone says whether a swap runs: a reverting route is refused with `move.routeUnread`.

**Record.** A swap is a move record with `direction: "out"`, `holdingId` naming the source and `intoHoldingId` naming the destination. Its `destination` is the destination's held portal. On a swap, the quote's `conversionOut` is what the destination vault takes in, `expectedOut` and `minOut` are the destination's shares, and `quote.out` keeps the two floors on the way out. Once this build opens the moves store, an older build refuses it.

**Settling and recovery.** The settle pass reads the destination vault's `Deposit` event before the portal deposit in the release's transaction as `assets`, and claims the deposit at the destination's held bridge. A stuck swap's recovery pays the source's shares on L1. On a fresh device, the replay finds the burn on the source's held bridge and asks the rail's swap port which holding it lands in.

**Earned.** The source's ledger takes a swap out at average cost once its burn is mined. The destination's ledger takes it in once its deposit is claimed, at what the destination vault took in, so Earned restarts at the swap. Funds on their way count in Savings at the destination's price. The Savings CSV lists no swap, because its funds never leave Savings.

## Savings on the executor

When the deployment's executor has the `erc4626`, `skyConverter` and `portalDeposit` adapters, the Sky holding gets an `executorView`: Savings as a USDS vault with the `DaiUsds` conversion. A holding on both rails takes new moves and swaps on the executor (`RAIL_RANK`); the escrow rail only finishes its own moves. Without the view, Savings moves through its escrows and a swap to or from Savings is refused with `move.noVaultSwap`.

Both rails burn zk-sUSDS, so a fresh device tells their moves apart by the burn's recovery memo and where it pays: an escrow move names a listed Sky factory and is replayed by the escrow rail, while an executor move names a vault move, pays the executor and is replayed by the executor rail.

A recovered move out or swap out of Savings on the executor pays sUSDS shares on L1 to the recovery address. A recovered escrow move out pays DAI.

**Late release.** An executor move goes late an hour after its burn is proven (a replayed move: after its burn). Its sheet then offers to send the release yourself, for the tip, or to recover. The relayer may still win; the loser reverts.
