---
title: Savings moves
---

# Savings moves

A Savings move carries funds between Main (the DAI bridge) and Savings (the sUSDS bridge). It is a withdrawal from the source bridge into a Sky escrow, which the relayer then runs to deposit into the other bridge. A move in burns zk-DAI and lands zk-sUSDS; a move out burns zk-sUSDS and lands zk-DAI. The burn, its record and its release are the ones in [Withdrawals](withdrawals.md#the-burn); this page covers where Savings is found, what a move costs and who receives it.

## Where Savings is found

Both bridges are rows of the pinned deployment, and oxide lists Sky savings as a feature of it: a `features` entry `fea-sky-<tag>` with project `sky`, the bridges it binds by role (`sUsds`, and `dai` for the DAI bridge an unstake deposits into) and its contracts, the `SkyEscrowFactory` and the `SkyWithdrawalExecutor`. `@obsidion/core/oxide` parses `features` and `featureBridge` resolves a role to its bridge. Front-core's `featureSkySavings` (`savingsDeployment.ts`) reads the pairing, the factory and the executor off the feature, with no L1 read and no portal or token constant. Before each move's burn, in either direction, the web wallet reads the factory's `DAI_PORTAL()` and `SUSDS_PORTAL()` once per session (`skyFactoryPortalsAt`) and refuses the move with `SkyFactoryMismatchError` unless they are the `dai` and `sUsds` bridges' portals (`assertSkyFactoryPortals`), so a misconfigured feature never burns into an escrow that deposits elsewhere. Adding the feature to a deployment needs no wallet release.

Sky is the first kind of the positions registry (`createPositions` in front-core's `engine/positions.ts`). The web wallet finds Sky where the pinned deployment lists the feature and its `dai` bridge is the pinned bridge, the one Main holds (`getSkySavings` in `savingsGateway.ts`); a feature that binds no `dai` bridge of the deployment, such as one whose DAI Portal is in another environment, finds none. It shows Savings only where the registry lists Sky: the profile's `positions` names `fea-sky-<tag>` with its sUSDS vault and portal, or the account holds Savings shares. A Sky the registry does not show still reads its shares and settles its moves. Both bridges sign through the deployment's one fleet, each request under its own portal's domain (see [Withdrawals](withdrawals.md#the-burn)).

An older move's escrow deposits into the bridges its own factory moves between. The settle pass finds them by the factory each move records, across every deployment of the manifest (`skyBridgesOfFactory`): the Sky feature that lists the factory, else a deployment that publishes it beside its fields, whose bridges are those of the portals the factory's `DAI_PORTAL()` and `SUSDS_PORTAL()` name, looked up across the manifest's deployments, with the sUSDS bridge's `plainWithdrawalExecutor` as its Sky executor. Oxide keeps a feature listed once a deployment has it. On mainnet a deployment that fails the mainnet gate is not searched. A malformed feature is left out of its deployment rather than failing it, and a feature without a usable bridge or contract leaves Savings hidden.

## What a move pays

A move pays three amounts, all in DAI. `quoteSavingsMove` (front-core `savingsMoveQuote.ts`) prices them on L1 before the burn and returns them in a `SavingsQuote` whose `unit` is the DAI token:

- **Protocol fee** (`withdrawalFee`): what the source bridge's withdrawal executor takes from the release, for its beneficiary. See [Where the fee goes](#where-the-fee-goes).
- **Release tip** (`releaseTip`): what the release pays the relayer that finalizes it on L1, net of the source's withdrawal subsidy.
- **Escrow tip** (`escrowTip`): what the escrow pays whoever runs it.

The burn's DAI value (`value`) is the amount on a move in and the shares' redemption value on a move out. The release leaves `escrowFunding = value - withdrawalFee - releaseTip` at the escrow, the run takes `escrowTip` from it, and the destination receives `net = escrowFunding - escrowTip`. The move sheet shows `fee = value - net` as its L1 fee row, says how much of it is the protocol fee and who receives it ("Includes a $0.10 protocol fee paid to 0x…"), and shows `net` as what the destination receives. A move in also shows how long the Savings rate takes to earn back the fees there and back; the way back is quoted the same way. An amount that cannot cover the fees is refused with what they come to (`SavingsFeeError`).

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
