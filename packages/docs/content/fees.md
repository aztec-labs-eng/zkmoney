# Fees

This page lists what zk.money charges for a tag, a deposit and a withdrawal, and when you pay
Ethereum gas.

## Tag

A random tag is free. Your first deposit pays only $0.50 in fees to cover registration.

Claiming a tag you choose costs $3.75, plus the same $0.50 in fees. The total of $4.25 comes out of
your first deposit. You can waive the $3.75 in the sign-up flow if you prove you own a wallet from
the zk.money that closed in 2024, or if one person claims a tag through your invite link. See
[Get started](/docs/get-started).

## Deposits

A deposit costs $0.40. It tops up the [fee-paying contract](/docs/glossary#fee-paying-contract),
which pays the Ethereum network fee of the relayer that moves your deposit into zk.money.

An ETH deposit to [Investments](/docs/investments) costs 0.00027 ETH, which tops up the fee-paying
contract the same way.

## Withdrawals

A withdrawal costs $0.20. It tops up the fee-paying contract, which pays the relayer that sends the
Ethereum transaction releasing your funds. A withdrawal that swaps, adds ETH or goes to another
network costs the same $0.20. The swap's price and the bridge's fee come on top.

An ETH withdrawal from Investments costs 0.00014 ETH.

A fast withdrawal adds a prover tip. zk.money shows it before you confirm.

## Swaps

If you deposit USDC or USDT, the deposit contract swaps it to DAI: USDC through Maker's LitePSM, and
USDT through Curve. You pay the price of that swap. If the swap would return less than 99 DAI for
every 100 USDC or USDT, it does not go through, and the deposit stays at its address. A deposit of
100 USDC does not necessarily become 100 DAI.

## Network fees inside zk.money

The network fees for your transactions inside zk.money are sponsored, so you pay none. Your account
has an allowance of 500 AZTEC tokens a day, which the fee-paying contract spends for you.

Each transaction uses the allowance for its Aztec Network fee. If a relayer finishes a step on
Ethereum, such as moving a deposit in or releasing a withdrawal, the cost of that step at current
gas prices uses the allowance too. **Settings** shows how much is left and when it renews.

Sponsorship is not guaranteed. It stops while the fee-paying contract is empty, and while a
transaction costs more than your allowance has left. That can happen when Ethereum gas prices are
high. You cannot pay a network fee out of your balance instead, so your transactions wait until the
allowance renews or gas prices fall.

zk.money can change or end sponsorship. There is no set end date.

## Ethereum gas

You pay the gas on your own deposit transaction. You pay gas again only if you do a job yourself:
"Finish deposit" on a late deposit, the last transaction of a withdrawal that no relayer finalizes,
or sending a failed deposit back to an address you control.
