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

A deposit costs $0.40. Of that, $0.25 goes to the relayers who move your deposit into zk.money, to
cover their Ethereum network fee, and $0.15 tops up the fee-paying contract.

An ETH deposit to [Investments](/docs/investments) costs 0.00027 ETH: 0.00017 ETH goes to the relayer
and 0.0001 ETH tops up the fee-paying contract.

## Withdrawals

A withdrawal costs $0.20: $0.10 for the Ethereum transaction that releases your funds on the portal
side, and $0.10 to top up the fee-paying contract.

An ETH withdrawal from Investments costs a network fee in ETH, which pays the relayer's Ethereum
transaction and follows gas prices, plus a 0.00007 ETH protocol fee that tops up the fee-paying
contract. zk.money shows both before you confirm.

## Swaps

If you deposit USDC or USDT, the deposit contract swaps it to DAI: USDC through Maker's LitePSM, and
USDT through Curve. You pay the price of that swap. If the swap would return less than 99 DAI for
every 100 USDC or USDT, it does not go through, and the deposit stays at its address. A deposit of
100 USDC does not necessarily become 100 DAI.

## Network fees inside zk.money

The Aztec Network fees for your transactions inside zk.money are sponsored, up to 100 transactions
per day, so you pay none. A payment, a withdrawal, a payment link and a cancel each use one
transaction. Setting up a deposit address uses the allowance too.

Sponsorship is not guaranteed. It stops while the fee-paying contract is empty, and while the Aztec
Network's fee is higher than that contract will pay. You cannot pay a network fee out of your
balance instead, so your transactions wait until sponsorship resumes.

zk.money can change or end sponsorship. There is no set end date.

## Ethereum gas

You pay the gas on your own deposit transaction. You pay gas again only if you do a job yourself:
"Finish deposit" on a late deposit, the last transaction of a withdrawal that no relayer finalizes,
or sending a failed deposit back to an address you control.
