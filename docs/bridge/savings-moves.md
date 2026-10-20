---
title: Savings moves
---

# Savings moves

A Savings move carries funds between Main (the DAI bridge) and Savings (the sUSDS bridge). It is a withdrawal from the source bridge into a Sky escrow, which the relayer then runs to deposit into the other bridge. A move in burns zk-DAI and lands zk-sUSDS; a move out burns zk-sUSDS and lands zk-DAI. The burn, its record and its release are the ones in [Withdrawals](withdrawals.md#the-burn); this page covers what a move costs and who receives it.

## What a move pays

A move pays three amounts, all in DAI. `quoteSavingsMove` (front-core `savingsMoveQuote.ts`) prices them on L1 before the burn and returns them in a `SavingsQuote` whose `unit` is the DAI token:

- **Protocol fee** (`withdrawalFee`): what the source bridge's withdrawal executor takes from the release, for its beneficiary. See [Where the fee goes](#where-the-fee-goes).
- **Release tip** (`releaseTip`): what the release pays the relayer that finalizes it on L1, net of the source's withdrawal subsidy.
- **Escrow tip** (`escrowTip`): what the escrow pays whoever runs it.

The burn's DAI value (`value`) is the amount on a move in and the shares' redemption value on a move out. The release leaves `escrowFunding = value - withdrawalFee - releaseTip` at the escrow, the run takes `escrowTip` from it, and the destination receives `net = escrowFunding - escrowTip`. The move sheet shows `fee = value - net` as its L1 fee row, says how much of it is the protocol fee and who receives it ("Includes a $0.10 protocol fee paid to 0x…"), and shows `net` as what the destination receives. A move in also shows how long the Savings rate takes to earn back the fees there and back; the way back is quoted the same way. An amount that cannot cover the fees is refused with what they come to (`SavingsFeeError`).

## Where the fee goes

The quote reads the source bridge's executor through the sdk's `WithdrawalExecutor` model and checks it serves the source portal (`readSavingsExecutor`).

- **Move in.** The release runs through Main's `PlainWithdrawalExecutor`, which extends oxide's `FeeChargingExecutorBase`. It takes `FEE` in DAI from the release and sends it to `BENEFICIARY`: the FPCFunder, or on the sandbox the stand-in anvil account 1 at 0.1 DAI (see [Executor fee and beneficiary](withdrawals.md#executor-fee-and-beneficiary)).
- **Move out.** The release runs through the Savings bridge's `SkyWithdrawalExecutor` (oxide `l1-contracts/src/periphery/experiments/sky/SkyWithdrawalExecutor.sol`). It does not extend `FeeChargingExecutorBase` and has no `FEE` or `BENEFICIARY`: it redeems the shares to DAI, pays the release tip and sends the rest on. The model types it as a `FeeFreeExecutor` with `fee: 0n`, so a move out pays no protocol fee. An sdk test fails if oxide's Sky executor ABI gains `FEE` or `BENEFICIARY`, so the model is revisited then.

A fee-charging Sky executor would make the move-out fee nonzero; the quote nets whatever fee the executor model reports in either direction.

## Tips

Both tips are paid in DAI. A move out's release pays its tip after the Sky executor redeems the shares, so sUSDS's vault rate never prices a tip. The sdk prices both through the tip seam (`tipQuote.ts`) at one USD per DAI (`SKY_TIP_TOKEN`), which is how the relayer values an L1 operation's payout:

- `quoteSkyReleaseTip` prices the release's measured gas (`SKY_RELEASE_GAS`; a move out's release adds the redeem and the conversion) at the relayer's quote price, adds the wallet's margin, and nets the source's withdrawal subsidy with `netOfSubsidy`. A move in nets Main's DAI subsidy; a move out nets the Sky executor's own subsidy (its `SUBSIDY`, the Savings entry's `withdrawalSubsidy`), which also pays in DAI. The front-core quote takes the netted tip as it is and subtracts no subsidy itself.
- `quoteSkyEscrowTip` simulates the relayer's exact run of the escrow, funded with `escrowFunding`, and prices its gas.

The ETH/USD price comes from the subsidy's `PRICE_FEED`. A stale or non-positive answer fails the quote, and no fixed tip replaces it.
