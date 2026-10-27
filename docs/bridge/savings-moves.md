---
title: Savings moves
---

# Savings moves

A Savings move carries funds between Main (the DAI bridge) and Savings (the sUSDS bridge). It is a withdrawal from the source bridge into a Sky escrow, which the relayer then runs to deposit into the other bridge. A move in burns zk-DAI and lands zk-sUSDS; a move out burns zk-sUSDS and lands zk-DAI. The burn, its record and its release are the ones in [Withdrawals](withdrawals.md#the-burn); this page covers where Savings is found, what a move costs and who receives it.

## Where Savings is found

Both bridges are rows of the pinned deployment, and oxide lists Sky savings as a feature of it: a `features` entry `fea-sky-<tag>` with project `sky`, the bridges it binds by role (`sUsds`, and `dai` for the DAI bridge an unstake deposits into) and its contracts, the `SkyEscrowFactory` and the `SkyWithdrawalExecutor`. `@obsidion/core/oxide` parses `features` and `featureBridge` resolves a role to its bridge. Front-core's `resolveSkySavings` (`savingsDeployment.ts`) reads the pairing, the factory and the executor off the feature, with no L1 read and no portal or token constant. Before each move's burn, in either direction, the web wallet reads the factory's `DAI_PORTAL()` and `SUSDS_PORTAL()` once per session (`skyFactoryPortalsAt`) and refuses the move with `SkyFactoryMismatchError` unless they are the `dai` and `sUsds` bridges' portals (`assertSkyFactoryPortals`), so a misconfigured feature never burns into an escrow that deposits elsewhere. Adding the feature to a deployment needs no wallet release.

The web wallet shows Savings when the pinned deployment lists the feature and its `dai` bridge is the pinned bridge, the one Main holds (`getSkySavings` in `savingsGateway.ts`). A feature that binds no `dai` bridge of the deployment, such as one whose DAI Portal is in another environment, leaves Savings hidden. Both bridges sign through the deployment's one fleet, each request under its own portal's domain (see [Withdrawals](withdrawals.md#the-burn)).

A deployment without the feature falls back to a `skyEscrowFactory` published beside its fields: the bridges are those of the portals the factory's `DAI_PORTAL()` and `SUSDS_PORTAL()` name, looked up across the manifest's deployments since a schema v4 manifest lists each portal as a deployment of its own, and the Sky executor is the sUSDS bridge's `plainWithdrawalExecutor`. The fallback can go once no served manifest publishes `skyEscrowFactory` that way; the sandbox no longer does.

An older move's escrow deposits into the bridges its own factory moves between. The settle pass finds them by the factory each move records, across every deployment of the manifest (`skyBridgesOfFactory`): the Sky feature that lists the factory, else a deployment that publishes it beside its fields. Oxide keeps a feature listed once a deployment has it. On mainnet a deployment that fails the mainnet gate is not searched. A malformed feature is left out of its deployment rather than failing it, and a feature without a usable bridge or contract leaves Savings hidden.

## What a move pays

A move pays three amounts, all in DAI. `quoteSavingsMove` (front-core `savingsMoveQuote.ts`) prices them on L1 before the burn and returns them in a `SavingsQuote` whose `unit` is the DAI token:

- **Protocol fee** (`withdrawalFee`): what the source bridge's withdrawal executor takes from the release, for its beneficiary. See [Where the fee goes](#where-the-fee-goes).
- **Release tip** (`releaseTip`): what the release pays the relayer that finalizes it on L1, net of the source's withdrawal subsidy.
- **Escrow tip** (`escrowTip`): what the escrow pays whoever runs it.

The burn's DAI value (`value`) is the amount on a move in and the shares' redemption value on a move out. The release leaves `escrowFunding = value - withdrawalFee - releaseTip` at the escrow, the run takes `escrowTip` from it, and the destination receives `net = escrowFunding - escrowTip`. The move sheet shows `fee = value - net` as its L1 fee row, says how much of it is the protocol fee and who receives it ("Includes a $0.10 protocol fee paid to 0x…"), and shows `net` as what the destination receives. A move in also shows how long the Savings rate takes to earn back the fee to move in. The opt-in sheet in [Idle funds](#idle-funds) also prices the move back out. An amount that cannot cover the fees is refused with what they come to (`SavingsFeeError`).

## Where the fee goes

The quote reads the source bridge's executor through the sdk's `WithdrawalExecutor` model and checks it serves the source portal (`readSavingsExecutor`).

- **Move in.** The release runs through Main's `PlainWithdrawalExecutor`, which extends oxide's `FeeChargingExecutorBase`. It takes `FEE` in DAI from the release and sends it to `BENEFICIARY`: the FPCFunder, or on the sandbox the stand-in anvil account 1 at 0.1 DAI (see [Executor fee and beneficiary](withdrawals.md#executor-fee-and-beneficiary)).
- **Move out.** The release runs through the Sky feature's `SkyWithdrawalExecutor` (oxide `l1-contracts/src/periphery/experiments/sky/SkyWithdrawalExecutor.sol`), which serves the sUSDS Portal beside the bridge's own `PlainWithdrawalExecutor`. The burn names it through the sdk's `escrow.executor` option, and the move's record keeps it. It does not extend `FeeChargingExecutorBase` and has no `FEE` or `BENEFICIARY`: it redeems the shares to DAI, pays the release tip and sends the rest on. The model types it as a `FeeFreeExecutor` with `fee: 0n`, so a move out pays no protocol fee. The wallet reads no fee off it. An sdk test pins the Sky executor's whole interface, so a fee added to oxide's contract under any name fails that test, and the model must then read it before a move out can charge it.

The executor's terms and its subsidy are immutables: the web wallet reads them once per session and every quote reuses them.

## Tips

Both tips are paid in DAI. A move out's release pays its tip after the Sky executor redeems the shares, so sUSDS's vault rate never prices a tip. The sdk prices both through the tip seam (`tipQuote.ts`) at one USD per DAI (`SKY_TIP_TOKEN`), which is how the relayer values an L1 operation's payout:

- `quoteSkyReleaseTip` prices the release's measured gas (`SKY_RELEASE_GAS`; a move out's release adds the redeem and the conversion) at the relayer's quote price, adds the wallet's margin, and nets the source's withdrawal subsidy with `netOfSubsidy`. Each release nets the subsidy of the executor it runs through, read from the executor's `SUBSIDY` (sdk `readExecutorSubsidy`): Main's DAI subsidy on a move in, the Sky executor's own on a move out, which also pays in DAI. The front-core quote takes the netted tip as it is and subtracts no subsidy itself.
- `quoteSkyEscrowTip` simulates the relayer's exact run of the escrow, funded with `escrowFunding`, and prices its gas.

The ETH/USD price comes from the subsidy's `PRICE_FEED`. A stale or non-positive answer fails the quote, and no fixed tip replaces it.

## Idle funds

A user can opt in to suggestions that move idle Main funds to Savings. The opt-in is off by default, and the wallet never moves funds by itself. Each suggested move opens the move sheet, where the user confirms it and accepts the terms as for any move in.

The opt-in sheet (`SavingsDefaultSheet`) opens from the Savings account's "Keep idle funds in Savings" card and from Settings → Savings. In it, the user sets a buffer, the amount Main keeps. The sheet prices a move in and the move back out of the shares it lands (`quoteSavingsRoundTrip`, front-core `savingsIdle.ts`). It prices them for the funds Main holds over the buffer, or for $1,000 when there are none. It shows the current APY, both fees, the time the rate takes to earn both fees back, and the net rate over 12 months after both fees. The way back is priced at today's fees and share price, and the copy says the rate is variable.

Two settings hold the choice, `savingsSuggestions` and `savingsBuffer` (`LocalConfig` in `@obsidion/core/constants`). They live in the wallet's database and carry to a new rollup's database like the other settings. Settings never turns suggestions on directly: its toggle opens the sheet, so the user sees the costs first.

While suggestions are on, Home records Main's settled balance against the buffer in the idle watch (`SavingsIdleWatchStorage`). The watch keeps when Main first stood above the buffer and the lowest balance seen since. A balance at or below the buffer ends the watch, and turning suggestions on or changing the buffer starts it again. Home skips a balance that is syncing or held by an upgrade. After 7 days above the buffer, the idle amount is the lowest balance less the buffer. Home then prices its round trip and suggests the move only if the rate earns both fees back within a year. "Review move" opens the move sheet at the amount the move in lands, so with the fee on top Main pays about the idle amount. "Not now" hides the suggestion for 7 days.

The watch sees Main only while a page is open. A dip and recovery while every page is closed, for example from another device, does not end the watch.
