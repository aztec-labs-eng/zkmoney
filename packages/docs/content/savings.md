# Savings

Savings lets you move funds from your Main Account into a vault that earns a variable rate. Main
Account is for day-to-day payments. Savings is a second, private account in your wallet, and its
balance grows at the vault's current rate.

## The two vaults

- **Sky Savings Rate.** Holds shares of Sky's savings vault (sUSDS). Sky's governance sets the rate.
  Sky earns it from its own protocol income, chiefly overcollateralized lending and US treasury
  holdings. The wallet lists its risk as low, backed 1:1 by dollar assets.
- **Steakhouse Prime on Morpho.** Holds shares of a Morpho vault curated by Steakhouse (steakUSDC).
  Its yield is interest from USDC loans on Morpho. The wallet lists its risk as medium, because the
  USDC is lent against BTC and ETH collateral.

Each rate is variable and set by the vault, not by zk.money. The yield is in the shares. Each share
redeems for a little more over time, so your Savings balance grows on screen without any
transaction. zk.money takes nothing from it.

The Savings screen shows each vault's current APY, and **Vault details** shows where its yield comes
from, when you can move back, and its risk. The Earnings calculator shows what a starting amount and
a monthly top-up could grow to at an assumed rate.

Home has an account switcher that shows Main Account, Savings and the total of the two. The activity
list has a Savings view for the moves.

## Move funds into or out of Savings

1. Open Savings from Home and choose **Add to Savings**, or open Move funds and pick the
   direction. Enter the amount Savings should receive. zk.money quotes the L1 fee and what Main
   Account pays, which is the amount plus the fee.
2. Review the sheet. It shows the amount, the L1 fee, what Main Account pays and the estimated time,
   usually about 40 minutes.
3. Accept the terms. Savings is governed by zk.money's [Terms of Use](/terms) and Sky's
   [Terms of Use](https://docs.sky.money/legal/skybase-international/terms-of-use) and
   [User Risks](https://docs.sky.money/legal/skybase-international/user-risks) for the Sky
   Savings Rate, or Morpho's [Terms of Use](https://morpho.org/terms-of-use) and
   [Risks](https://docs.morpho.org/learn/resources/risks/) for Steakhouse Prime. Tick the box to
   confirm you have read them. The sheet asks on your first move into each vault on this device,
   and again when the vault's terms change.
4. Confirm with your passkey. Keep the tab open until the move is sent. After that the move runs
   on its own, and the activity list shows where it stands.

Moving money back works the same way with **Move to Main Account**. A move into Savings counts as a
withdrawal from Main Account, so it must stay within the $5,000 limit per withdrawal, fees included.
See [Limits](/docs/limits). A move back to Main Account is not held to $5,000. It is limited only by
the vault portal's own maximum per withdrawal, counted in shares.

A move goes from your private balance on the Aztec Network to the vault on Ethereum and back, so
Ethereum shows the vault, the amount and the shares bought or sold, but not your tag or total
balance. See [Privacy](/docs/privacy). Only your passkey can start a move, and a relayer can only
carry out the move you signed. If no relayer runs it, the activity list lets you run it yourself.
See [Services and risks](/docs/trust).

## What it costs

Each move pays an L1 fee. It covers the Ethereum network fees of the move, paid as tips to whoever
runs it. A move into Savings also pays the same protocol fee as any withdrawal from Main Account,
which tops up the fee-paying contract. A move out of the Sky Savings Rate pays no protocol fee. The
sheet shows the fee before you confirm.

A move into Savings pays the fee on top of the amount, so Savings lands what you typed and Main
Account pays the amount plus the fee. The exception is **MAX**, which moves the whole balance, so
the fee comes off it and Savings lands a little less. A move back to Main Account takes the fee off
what lands.

Moving in and back out pays the fee twice. Small amounts, or short stays, may never earn back their
fees.

## Risks and timing

- A move takes about 40 minutes, and the funds are in transit meanwhile. They leave one account when
  the move is confirmed and reach the other once Ethereum's message settles on the Aztec Network.
  You cannot spend them in between.
- Savings is held in vault shares, and its value is quoted in dollars at the vault's share price.
  The figure you see is what the shares redeem for at the current price, so a move out lands the
  quoted amount at that moment's price.
- The rate changes. Sky sets the Savings Rate and can change it at any time. Earnings in the
  calculator are an illustration at the rate you choose, not a promise.
- Savings depends on the same relayers as withdrawals. If no relayer runs a move, the activity list
  offers to let you run it yourself, with your own Ethereum wallet and gas, the same way as a late
  withdrawal. See [Withdraw](/docs/withdraw).

## Troubleshooting moves

- **"The Savings co-signer isn't reachable."** The Oxide enclave that co-signs Savings moves is
  down. Your funds are where they were. Try again in a moment.
- **"The amount does not cover the L1 fee."** The sheet shows the fee beside it. Move a larger
  amount, or wait until Ethereum network fees are lower.
- A move is taking longer than the estimate. Open it from the activity list. It says which leg
  it is waiting on, and offers to let you run the Ethereum leg yourself after the usual wait.

If none of these fits, Settings in the web wallet has Report a bug and a place to send feedback.
