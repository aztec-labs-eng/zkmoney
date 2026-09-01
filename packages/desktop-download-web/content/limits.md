# Limits and availability

Read this page before you put money in. It holds the rules that stop you, and the costs that come
out of your money.

## Where you can use zk.money

Our terms do not permit use of zk.money from these places.

- Iran
- North Korea
- Cuba
- The Crimea, Donetsk and Luhansk sub-regions of Ukraine
- The United Kingdom
- New York State

This is a rule in our terms, not a rule in the contracts. The contracts hold no list of places and
no list of addresses.

## How much you can move

Keep every deposit, every payment and every withdrawal below **2,500 US dollars**. That is the
product limit.

The contract on Ethereum stops you at a slightly higher number: 2,583 units of the token. The two
numbers differ because a deposit of USDC or USDT is swapped first, and the contract must leave room
for the price of that swap. Treat 2,500 as your limit. Do not plan on the gap.

The cap applies to each transaction, not to your balance. You can hold more than 2,500 US dollars.
You move it in separate transactions.

The wallet warns you before a deposit that is over the cap. It does not warn you before a payment or
a withdrawal that is over the cap. Those fail when you make them.

There is also one shared limit on deposits: **50,000 US dollars per day, across all users**. It is a
bucket that every deposit draws from, and it fills again as time passes. There is no daily reset.
There is no share reserved for you.

Your wallet does not read the space left in the bucket before it tries. If a deposit is larger than
the space left, the Ethereum transaction fails. Your money stays at the deposit address. It is not
lost. You can try again later, or you can send it back to an Ethereum address you control from the
activity list.

The caps exist for two reasons. They hold down the loss in the failure described on
[Security and exit](/docs/security-and-exit). They are also a launch safeguard, while the system is
new.

## What it costs

**Money in.** Two fixed amounts come out of a deposit. The first pays the person who moves your
deposit from its arrival address into the network. The second funds the contract that pays your
network fees. Each one is 0.25 in the deposited token, so about 0.50 US dollars leaves a deposit
before it reaches your balance.

**Money out.** A withdrawal pays 0.10 to the person who sends the last Ethereum transaction, and
0.25 to the fee contract. Both come out of the amount you withdraw. You receive the rest.

**The swap.** If you deposit USDC or USDT, the deposit contract swaps it to DAI through Curve. You
pay the price of that swap. The swap sets no price floor. You take the market price at that moment,
whatever it is. A deposit of 100 USDC does not become 100 DAI.

**Network fees inside zk.money.** You pay none today. A contract that we fund pays them. You get
**100 transactions per day**. The iOS app counts them per device. The web wallet counts them per
account. The count fills again the next day.

We have no charge beyond the amounts above. A yearly subscription that keeps your handle and covers
your fees is planned. It is not built, and we give no date. We also give no date for the end of the
free fee cover.

## Which tokens

The portal holds one token: **DAI** on Ethereum.

You can deposit DAI, USDC or USDT. USDC and USDT are swapped to DAI on the way in.

You cannot deposit any other token. A new token needs a new portal contract.

## Address screening

We screen Ethereum addresses against a sanctions policy. The service is Predicate. The check runs
off the chain.

We screen twice: the wallet you deposit from, and the address you withdraw to.

The wallet checks the address while you type it, and it stops you before you spend anything.

- A blocked deposit wallet reads: "This wallet can't be used to deposit. Connect a different one."
- A blocked withdrawal address reads: "This address can't receive withdrawals."
- If the service does not answer, the wallet says it could not verify the address and offers Retry.
  It does not let you continue.

Our relayer applies the same policy when it finishes a withdrawal on Ethereum. A blocked address
means our relayer does not act.

The contract holds no list of addresses. The screen is a policy that we and our relayer apply.

## Changing the limits

We cannot raise these caps. They are fixed in the portal contract when it is deployed, and nothing
can change them afterwards.

A new limit needs a new portal contract, and it needs you to choose to move your money to it. We
expect the caps to grow as the system spreads across more operators. We give no date.
