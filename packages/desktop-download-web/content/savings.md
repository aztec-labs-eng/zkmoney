# Savings

Savings is a second account inside your wallet that earns the Sky Savings Rate on the funds you move
into it. Your Main Account is for day-to-day payments. Savings holds USDS in Sky's savings vault,
privately, and its value ticks up at the current rate while you watch.

The rate is variable and set by Sky, not by zk.money. The Savings screen shows the current APY, and
the Earnings calculator lets you see what a starting amount and a monthly top-up could grow to at
an assumed rate.

## How it works

Your wallet holds two private balances on the Aztec Network: DAI in Main Account, and shares of
Sky's savings vault (sUSDS) in Savings. Moving funds between them is a round trip through Ethereum.
zk.money withdraws the amount from one account into an escrow on Ethereum, the escrow deposits it
into the vault or redeems it, and the result is deposited back into the other account. A relayer
runs the Ethereum legs for you, and nobody along the way learns who owns the funds. See
[Privacy](/docs/privacy).

The accounts show up as one wallet. Home has an account switcher that shows Main Account, Savings,
and the total of the two. The activity list has a Savings view for the moves.

## Moving funds into Savings

1. **Open Savings from Home** and choose **Add to Savings**, or open Move funds and pick the
   direction. Enter the amount to move. zk.money quotes the L1 fee and what Savings receives.
2. **Review.** The sheet shows the amount, the L1 fee, what Savings receives, and the estimated
   time, usually about 40 minutes. It also says how long it takes at the current rate to earn back
   the fees of moving in and back out, and warns you when that is more than a year.
3. **Confirm with your passkey.** Keep the tab open until the move is sent. After that the move
   runs on its own, and the activity list shows where it stands.

Moving funds back works the same way with **Move to Main Account**. A move is one withdrawal under
the per-withdrawal cap, so it must stay below $2,500 including fees; see [Limits](/docs/limits).

## What it costs

Each move pays an L1 fee, taken from the amount you move: the Ethereum gas of the escrow and the
deposit back, plus the same top-up to the fee-paying contract as any withdrawal. The sheet shows
the fee before you confirm. Moving in and back out pays the fee twice, which is why the sheet tells you
the payback time. Small amounts, or short stays, may never earn back their fees.

## What to watch for

- **A move takes about 40 minutes, and the funds are in transit meanwhile.** They leave one account
  when the move is confirmed and reach the other once Ethereum's message settles on Aztec. You
  cannot spend them in between.
- **Savings is in USDS, and its value is quoted in dollars at Sky's share price.** The figure you
  see is what the shares redeem for at the current price, so a move out lands the quoted amount at
  that moment's price.
- **The rate changes.** Sky sets the Savings Rate and can change it at any time. Earnings in the
  calculator are an illustration at the rate you choose, not a promise.
- **Savings depends on the same relayers as withdrawals.** If no relayer runs a move, the activity
  list offers to let you run it yourself, with your own Ethereum wallet and gas, the same way as
  a late withdrawal; see [Withdraw](/docs/withdraw).

## Troubleshooting moves

- **"Savings isn't available on this network."** The network this wallet is connected to has no
  Savings. It is available on Ethereum mainnet.
- **"The Savings co-signer isn't reachable."** The enclave that co-signs Savings moves is down. Your
  funds are where they were. Try again in a moment.
- **"The amount does not cover the move's fees."** Move a larger amount, or wait for lower Ethereum
  gas.
- **A move is taking longer than the estimate.** Open it from the activity list. It says which leg
  it is waiting on, and offers to let you run the Ethereum leg yourself after the usual wait.

If none of these is it, Settings in the web wallet has Report a bug, and a place to send feedback.
