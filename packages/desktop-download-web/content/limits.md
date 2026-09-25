# Limits

## Which tokens

The portal holds one token: **DAI** on Ethereum.

You can deposit DAI, USDC or USDT, including for the deposit that claims your tag. USDC and USDT
are swapped to DAI on the way in.

You cannot deposit any other token.

Deposits come from Ethereum only. A token on any other chain cannot reach a deposit address.

## How much you can move

Every deposit, every payment and every withdrawal can be up to **$2,500**. The limit is on each
transaction, not on your balance or on your day: you can hold more than that, and move it in
separate transactions. Each transaction pays its own fee.

- **A deposit** counts what you send, fees included. The deposit fee comes out of that $2,500, so
  you receive a little less.
- **A withdrawal** counts what leaves your balance, fees included. The withdrawal fee comes out of
  that amount.
- **zk.money counts 1 DAI, USDC or USDT as $1** for this limit. This is a fixed rate, not a market
  price. A USDC or USDT deposit is still swapped to DAI at the market rate.

zk.money checks a deposit you send from a connected wallet, and every withdrawal, against the limit
before you send it. If the amount is over it, zk.money says so and offers the largest amount that
fits. It does not change the amount for you. zk.money cannot check a transfer that another wallet
sends to a deposit address, and it does not check a payment against this limit before you send it.

Deposits also share one deposit capacity across all users. The portal contract of each deployment
sets its size and how fast it refills. Every deposit draws from it, and it refills continuously as
time passes. It does not reset at midnight, and no share of it is reserved for you. If a deposit is
larger than the capacity left when it is processed, it cannot be moved in until enough capacity has
refilled, and zk.money cannot promise when that happens. Your funds stay at the deposit address and
are not lost. You can check again later, or send them back to an Ethereum address you control from
your activity list.

These limits exist for two reasons. They hold down the loss in the failure described on
[Trust model](/docs/trust). They are also a launch safeguard, while the system is new.

## What it costs

**The tag.** Claiming a tag costs $4.90, and an additional $0.10 goes to a fee-paying contract. The
total of $5 comes out of your first deposit. You can waive the $4.90 tag fee in the sign-up flow if
you're eligible; see [Get started](/docs/get-started). If your tag claim fee is waived, you'll pay
$0.60 in fees in your first deposit.

**Deposits.** A deposit costs $0.35. Of that, $0.25 goes to the relayers who move your deposit into
zk.money, to subsidise their Ethereum gas, and $0.10 tops up the fee-paying contract.

**Withdrawals.** A withdrawal costs $0.20 — $0.10 for the Ethereum transaction that releases your
funds on the portal side, and $0.10 to top up the fee-paying contract.

**The swap.** If you deposit USDC or USDT, the deposit contract swaps it to DAI through Curve. You
pay the price of that swap. The swap sets no price floor. You take the market price at that moment,
whatever it is. A deposit of 100 USDC does not necessarily become 100 DAI.

**Network fees inside zk.money.** No network fees are paid in zk.money today: a fee-paying contract
sponsors your transactions. Sponsorship is a separate allowance from the deposit limits. It counts
transactions, not amounts. A payment, a withdrawal, a payment link and a cancel each use one
sponsored transaction. How many you have, and whether they renew, depends on the sponsorship your
account is enrolled in.

Sponsorship is not guaranteed. It stops while the fee-paying contract is empty, and while the Aztec
Network's fee is higher than that contract will pay. You cannot pay a network fee out of your
balance instead, so your transactions wait until sponsorship resumes.

**Ethereum gas.** You pay the gas on your own deposit transaction. You pay gas again only if you do
a job yourself: "Sweep now" on a late deposit, the last transaction of a withdrawal that no relayer
finalizes, or sending a failed deposit back to an address you control.

There is no charge beyond the amounts above.

The free fee cover is subject to change in the future. There is no date for when it ends.

## Address screening

Ethereum addresses are screened against a sanctions policy using Predicate. The check runs offchain.

The wallet you deposit from and the address you withdraw to are both screened.

The check runs as you type an address, and again when you confirm, before anything is spent. A
blocked address stops you there.

- A blocked deposit wallet reads: "This wallet can't be used to deposit. Connect a different one."
- A blocked withdrawal address reads: "This address can't receive withdrawals."
- If the service does not answer, the wallet says it could not verify the address and offers Retry.
  It does not let you continue.

The relayer applies the same policy when it finishes a withdrawal on Ethereum. A blocked address
means the relayer does not act.

The contract holds no list of addresses. The screening is a policy applied by the zk.money frontend
and the relayer.

## Changing the limits

The shared deposit capacity and the network's own per-transaction ceiling are fixed in the portal
contract when it is deployed, and nothing can change them afterwards. Raising them needs a new portal
contract, and it needs you to choose to move your funds to it.

The $2,500 limit is zk.money policy, set below the network's ceiling. It cannot go above that ceiling
without a new portal contract. The limits are expected to grow as the system spreads across more
operators. There is no set date for when they will be changed.
