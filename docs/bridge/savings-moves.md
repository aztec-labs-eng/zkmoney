---
title: Savings moves
---

# Savings moves

A Savings move carries funds between Main (the DAI bridge) and Savings (the sUSDS bridge). It is a withdrawal from the source bridge into a Sky escrow, which the relayer then runs to deposit into the other bridge. A move in burns zk-DAI and lands zk-sUSDS; a move out burns zk-sUSDS and lands zk-DAI. The burn, its record and its release are the ones in [Withdrawals](withdrawals.md#the-burn); this page covers where Savings is found, what a move costs and who receives it.

## Where Savings is found

Both bridges are rows of the pinned deployment, and oxide lists Sky savings as a feature of it: a `features` entry `fea-sky-<tag>` with project `sky`, the bridges it binds by role (`sUsds`, and `dai` for the DAI bridge an unstake deposits into) and its contracts, the `SkyEscrowFactory` and the `SkyWithdrawalExecutor`. `@obsidion/core/oxide` reads each feature as a holding (`deploymentHoldings`): its id, its rail (`skyEscrow`), its base bridge (`dai`), its held bridge (`sUsds`), the factory and the executor. The config profile's `holdings` list names the holdings the account sees, in order (`holdingCatalog`). A profile without the list shows the deployment's first Sky feature, when it is usable and its `dai` bridge is the pinned one (`pinnedHoldings`). An empty list shows none. Shares the account already holds of an unlisted holding can still move out. Adding the feature to a deployment needs no wallet release. A profile with `portals` offers these savings only when `portals.savings` names the feature's id and portals.

Before a move's quote, the Sky escrow port (front-core `skyEscrowRoutes.ts`) reads the holding's route on L1: the factory's `DAI_PORTAL()` and `SUSDS_PORTAL()`, and the portal each executor serves. It refuses with `move.routeMismatch` unless they are the base and held bridges' portals, so a misconfigured feature never burns into an escrow that deposits elsewhere. Both bridges sign through the deployment's one fleet, each request under its own portal's domain (see [Withdrawals](withdrawals.md#the-burn)).

A move belongs to the holding whose factory made its escrow. On a fresh device the replay (`replayMoves.ts`) rebuilds each move from the account's burns whose recovery memo names a listed holding's factory; a burn it cannot place is counted and logged. A rebuilt move has no burn record, so its settle pass reads its release's time from the release's L1 block, and an escrow nobody ran offers its run as it does on the device that moved. An older build's saved moves are converted once when the moves store opens (`storageMigrations/savingsMoves.ts`); a move of a factory no listed holding names is skipped and logged.

## What a move pays

A move pays three amounts, all in DAI. The port's `quote` prices them on L1 before the burn:

- **Protocol fee** (`withdrawalFee`): what the source bridge's withdrawal executor takes from the release, for its beneficiary (`feeBeneficiary`). See [Where the fee goes](#where-the-fee-goes).
- **Release tip**: what the release pays the relayer that finalizes it on L1, net of the source's withdrawal subsidy.
- **Escrow tip**: what the escrow pays whoever runs it.

The burn's DAI value is the amount on a move in and the shares' redemption value on a move out. The release leaves `value - withdrawalFee - releaseTip` at the escrow, the run takes the escrow tip from it, and the destination receives the rest (`conversionOut`). The move sheet shows `value - conversionOut` as its L1 fee row, says how much of it is the protocol fee and who receives it ("Includes a $0.10 protocol fee paid to 0x…"), and shows what the destination receives. A move in also shows how long the Savings rate takes to earn back the fees there and back; the way back is quoted the same way. An amount that cannot cover the fees is refused with what they come to (`move.tipsExceedAmount`).

## Where the fee goes

The route reads the source bridge's executor through the sdk's `WithdrawalExecutor` model and checks it serves the source portal.

- **Move in.** The release runs through Main's `PlainWithdrawalExecutor`, which extends oxide's `FeeChargingExecutorBase`. It takes `FEE` in DAI from the release and sends it to `BENEFICIARY`: the FPCFunder, or on the sandbox the stand-in anvil account 1 at 0.1 DAI (see [Executor fee and beneficiary](withdrawals.md#executor-fee-and-beneficiary)).
- **Move out.** The release runs through the Sky feature's `SkyWithdrawalExecutor` (oxide `l1-contracts/src/periphery/experiments/sky/SkyWithdrawalExecutor.sol`), which serves the sUSDS Portal beside the bridge's own `PlainWithdrawalExecutor`. The burn names it through the sdk's `escrow.executor` option, and the move's record keeps it. It does not extend `FeeChargingExecutorBase` and has no `FEE` or `BENEFICIARY`: it redeems the shares to DAI, pays the release tip and sends the rest on. The model types it as a `FeeFreeExecutor` with `fee: 0n`, so a move out pays no protocol fee. The wallet reads no fee off it. An sdk test pins the Sky executor's whole interface, so a fee added to oxide's contract under any name fails that test, and the model must then read it before a move out can charge it.

The executor's terms and its subsidy are immutables: the route read carries them, and every quote of the route reuses them.

## Tips

Both tips are paid in DAI. A move out's release pays its tip after the Sky executor redeems the shares, so sUSDS's vault rate never prices a tip. The sdk prices both through the tip seam (`tipQuote.ts`) at one USD per DAI (`SKY_TIP_TOKEN`), which is how the relayer values an L1 operation's payout:

- `quoteSkyReleaseTip` prices the release's measured gas (`SKY_RELEASE_GAS`; a move out's release adds the redeem and the conversion) at the relayer's quote price, adds the wallet's margin, and nets the source's withdrawal subsidy with `netOfSubsidy`. Each release nets the subsidy of the executor it runs through, read from the executor's `SUBSIDY` (sdk `readExecutorSubsidy`): Main's DAI subsidy on a move in, the Sky executor's own on a move out, which also pays in DAI. The front-core quote takes the netted tip as it is and subtracts no subsidy itself.
- `quoteSkyEscrowTip` simulates the relayer's exact run of the escrow, funded with `escrowFunding`, and prices its gas.

The ETH/USD price comes from the subsidy's `PRICE_FEED`. A stale or non-positive answer fails the quote, and no fixed tip replaces it.

## Tipping an exit from an investing asset

Oxide's relayer values a payout token that is not a USD stablecoin or a vault over one at one USD a whole token, so a release that tips in WETH or WBTC never looks worth its gas. An exit from a spot holding (a sell, or a swap out of one) therefore tips the relayer in DAI through a tip lane: a fixed slice of the source, swapped by the holding's own conversion to the base's token and paid to the deployment's `OperationExecutor`, which hands the relayer what the release gains it. The relayer tip is zero, and the release names DAI as its payout token. The sdk's `needsTipLane` decides when a route takes one, `sizeTipLane` sizes it from a pool quote (at least 0.01 DAI), and the route, the quote and every fit check follow it. A mainnet-fork run showed a relayer that checks profit release such a sell and defer the same sell tipped in WETH.

Oxide's route builder refuses two lanes paid at one adapter (`withdrawal_route.ts`, `assertDistinctPaidAt`), because it runs each step on its adapter's whole balance. A sell's lane and the sell itself both start at the Uniswap adapter, so the sell itself starts with an unwrap and a wrap at the executor's WETH adapter, which works only for the token that adapter wraps. Any other asset's exit is refused with `move.noTipRoute`, and a swap from an asset into a vault does not fit a withdrawal's recovery data with the detour (`move.routeTooLong`). The prefix is temporary: it composes Oxide's public steps and copies none of its logic. Owner: the wallet team, through the upstream ask O-8 (let a fixed lane share its first adapter with the remainder lane). Removal: once O-8 is in the pin, I-12b deletes the prefix and the adapter clause of `move.noTipRoute`. A drift test fails when a repin lets two lanes start at one adapter.

## Swapping between vaults

A swap moves a holding's shares straight into another holding in one burn, without passing through Main. The wallet's screens call it a switch. Both holdings must run on the executor rail, through one `MultiStepExecutor` on one chain; Savings swaps there through its executor view ([Swapping Savings](#swapping-savings)), and any other pair is refused with `move.noVaultSwap`. The engine starts one with `Moves.vaultSwap(fromId, toId, amount, …)`, and the sandbox with `pnpm holdings swap --from <id> --into <id> --amount <n>`. A swap into a holding the profile does not list is refused with `move.exitOnly`.

**Route.** The sdk's `compileVaultSwap` runs the source's steps out, then the destination's steps in: the source vault's redeem, its conversion to the base's token, the destination's conversion to its vault's asset, the destination vault's deposit, and a portal deposit into the destination's held bridge. When the two vaults hold one asset, both conversions are skipped. The burn's recovery data takes up to seven chunks (a USDC vault into a USDS vault), so the Claim FPC's per-call withdraw budget is priced at seven (`MAX_WITHDRAWAL_RECOVERY_CHUNKS`). A route that needs more chunks is refused with `move.routeTooLong` before any L1 read.

**Quote.** `quoteVaultSwap` prices the relayer tip in the source's shares, as a move out does, and simulates the route to set a floor for each step that returns a token: the redeem, the source's conversion, what the destination vault takes in, and the destination's shares. The simulation alone says whether a swap runs: a reverting route is refused with `move.routeUnread`.

**Record.** A swap is a move record with `direction: "out"`, `holdingId` naming the source and `intoHoldingId` naming the destination. Its `destination` is the destination's held portal. On a swap, the quote's `conversionOut` is what the destination vault takes in, `expectedOut` and `minOut` are the destination's shares, and `quote.out` keeps the two floors on the way out. Once this build opens the moves store, an older build refuses it.

**Settling and recovery.** The settle pass reads the destination vault's `Deposit` event before the portal deposit in the release's transaction as `assets`, and claims the deposit at the destination's held bridge. A stuck swap's recovery pays the source's shares on L1. On a fresh device, the replay finds the burn on the source's held bridge and asks the rail's swap port which holding it lands in.

**Earned.** The source's ledger takes a swap out at average cost once its burn is mined. The destination's ledger takes it in once its deposit is claimed, at what the destination vault took in, so Earned restarts at the swap. Funds on their way count in Savings at the destination's price. The Savings CSV lists no swap, because its funds never leave Savings.

## Swapping Savings

Savings has two paths. Its moves in and out use its Sky escrows, as above. A swap between Savings and a vault uses the executor: when the deployment's executor has the `erc4626`, `skyConverter` and `portalDeposit` adapters, `@obsidion/core/oxide` gives the Sky holding an `executorView`, which is Savings as a USDS vault with the `DaiUsds` conversion, and the executor rail binds it as a holding it only swaps (`vaultSwapOnly`). `vaultSwapTargets` and `vaultSwapQuotes` find the swapping rail as `Moves.vaultSwap` does, so the move sheet offers and quotes the swap both ways. Without the view, a swap to or from Savings is refused with `move.noVaultSwap`.

Both paths burn zk-sUSDS, so a fresh device tells them apart by the burn's recovery memo and where it pays: a move out names a listed Sky factory and is replayed by the escrow rail, while a swap names a vault move, pays the executor and is replayed by the executor rail.

A recovered swap out of Savings pays sUSDS shares on L1 to the recovery address, not DAI as a recovered move out does.
