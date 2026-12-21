# Fees

This page lists what zk.money charges for a tag, a deposit and a withdrawal, and when users pay
Ethereum gas.

## Tag

Claiming a tag you choose costs $3.75, and you'll pay $0.50 in fees to cover registration. The total
of $4.25 comes out of your first deposit. You can waive the $3.75 tag fee in the sign-up flow if
you're eligible; see [Get started](/docs/get-started). If your tag claim fee is waived, you'll pay
$0.50 in fees in your first deposit.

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
contract. The withdrawal review shows both.

## Swaps

If you deposit USDC or USDT, the deposit contract swaps it to DAI: USDC through Maker's LitePSM, and
USDT through Curve. You pay the price of that swap. If the swap would return less than 99 DAI for
every 100 USDC or USDT, it does not go through, and the deposit stays at its address. A deposit of
100 USDC does not necessarily become 100 DAI.

A withdrawal that arrives as USDC is swapped from DAI through Maker's LitePSM, which charges no swap
fee today: each DAI left after the withdrawal fee becomes one USDC.

## Network fees inside zk.money

No network fees are paid in zk.money today. You get **100 free transactions per day**. A payment, a
withdrawal, a payment link and a cancel each use one transaction. Setting up a deposit address uses
the allowance too.

Sponsorship is not guaranteed. It stops while the fee-paying contract is empty, and while the Aztec
Network's fee is higher than that contract will pay. You cannot pay a network fee out of your
balance instead, so your transactions wait until sponsorship resumes.

The free fee cover is subject to change in the future. There is no date for when it ends.

## Ethereum gas

You pay the gas on your own deposit transaction. You pay gas again only if you do a job yourself:
"Finish deposit" on a late deposit, the last transaction of a withdrawal that no relayer finalizes,
or sending a failed deposit back to an address you control.
