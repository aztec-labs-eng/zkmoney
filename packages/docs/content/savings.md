# Savings

Savings lets you earn a variable rate on part of your balance. It is a second private account in
your wallet, next to your Main Account, which you use for everyday payments.

## The two vaults

You choose which vault your Savings goes into.

- **Sky Savings Rate.** Holds shares of Sky's savings vault (sUSDS). Sky's governance sets the rate,
  and Sky pays it from its own income, mostly from overcollateralized loans and US Treasury bills.
  The wallet lists its risk as low, because it is backed 1:1 by dollar assets.
- **Steakhouse Prime on Morpho.** Holds shares of a Morpho vault curated by Steakhouse (steakUSDC).
  It earns interest on USDC lent on Morpho. The wallet lists its risk as medium, because the USDC is
  lent against BTC and ETH.

Each vault sets its own rate, and the rate changes. Your Savings balance grows because each share
is worth a little more over time. You do not need to do anything, and zk.money takes no share of
the yield.

The Savings screen shows each vault's current APY. **Vault details** shows where the yield comes
from, how long a move back takes and the vault's risk. The Earnings calculator estimates what a
starting amount and a monthly top-up could grow to at a rate you choose.

On Home, the account switcher shows your Main Account, your Savings and the total of both.
**Activity** has a Savings view that lists your moves.

## Move funds into or out of Savings

1. On Home, open Savings and select **Add to Savings**.
2. Enter the amount you want in Savings. zk.money shows the L1 fee, which is the Ethereum network
   fee for the move, and the total your Main Account pays.
3. Check the amount, the fee and the estimated time, usually about 40 minutes.
4. The first time you move funds into a vault on a device, accept its terms. zk.money asks again if
   the terms change.
5. Confirm with your passkey. Keep the tab open until the move is sent. **Activity** then shows its
   progress.

To move funds back, select **Move to Main Account** and follow the same steps.

Savings is covered by zk.money's [Terms of Use](/terms). The Sky Savings Rate is also covered by
Sky's [Terms of Use](https://docs.sky.money/legal/skybase-international/terms-of-use) and
[User Risks](https://docs.sky.money/legal/skybase-international/user-risks). Steakhouse Prime is
also covered by Morpho's [Terms of Use](https://morpho.org/terms-of-use) and
[Risks](https://docs.morpho.org/learn/resources/risks/).

A move into Savings counts as a withdrawal from your Main Account, so it must be under $5,000,
including fees. See [Limits](/docs/limits). A move back to your Main Account has no $5,000 limit.
Only the vault's own maximum per withdrawal applies.

Each move goes from the Aztec Network to the vault on Ethereum, or back. Ethereum shows the vault,
the amount and the shares bought or sold, but not your tag or your balance. See
[Privacy](/docs/privacy). Only your passkey can start a move, and a relayer can only carry out the
move you signed. See [Services and risks](/docs/trust).

## What it costs

Each move pays an L1 fee for its Ethereum transactions. The fee goes to the relayers who send them.
A move into Savings also pays the same protocol fee as a withdrawal, which tops up the fee-paying
contract. A move out of the Sky Savings Rate has no protocol fee.

When you move funds into Savings, the fee is added on top. Savings receives the amount you entered,
and your Main Account pays that amount plus the fee. If you select **MAX** to move your whole
balance, the fee comes out of the balance, so Savings receives a little less. When you move funds
back, the fee comes out of the amount, so your Main Account receives the amount minus the fee.

A move in and a move back each pay the fee. A small amount, or a short stay, may not earn enough to
cover both fees.

## Risks and timing

- A move takes about 40 minutes. During that time, the funds have left one account and have not yet
  reached the other, so you cannot spend them.
- Savings holds vault shares. zk.money shows their value in dollars at the vault's current share
  price. A move back pays out at the share price when the move runs.
- Rates change. Sky can change the Sky Savings Rate at any time. The Earnings calculator is an
  estimate at the rate you choose, not a promise.
- Savings uses the same relayers as withdrawals. If no relayer runs your move, **Activity** lets
  you run it yourself from your own Ethereum wallet and pay the gas. See [Withdraw](/docs/withdraw).

## Troubleshooting moves

- **"The Savings co-signer isn't reachable."** The Oxide enclave that co-signs Savings moves is
  down. Your funds have not moved. Try again in a moment.
- **"The amount does not cover the L1 fee."** Move a larger amount, or wait until Ethereum network
  fees are lower.
- **A move is taking longer than the estimate.** Open it in **Activity** to see which step it is
  waiting on. After the usual wait, you can run the Ethereum step yourself.

Report any other problem from **Settings** > **Report a bug**.
