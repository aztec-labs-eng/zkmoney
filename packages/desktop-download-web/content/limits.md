# Limits and availability

<!-- SOURCE: limits.md, verbatim unless marked. Sections reordered so "Which tokens" comes before
the amounts, and the fee sentences from guides.md "What you pay" are merged in. -->

## Where you can use zk.money

Our terms do not permit use of zk.money from these places.

- Iran
- North Korea
- Cuba
- The Crimea, Donetsk and Luhansk sub-regions of Ukraine
- The United Kingdom
- New York State

This is a rule in the terms of use of the zk.money frontend.

## Which tokens

The portal holds one token: **DAI** on Ethereum.

You can deposit DAI, USDC or USDT. USDC and USDT are swapped to DAI on the way in.

<!-- CHANGED: supplied copy read "a new portal contract on the Aztec Network"; set to Ethereum,
where every other page puts the portal (index.md "the portal on Ethereum that holds the L1-bridged
DAI", and the line above: "DAI on Ethereum"). Correct this if the portal is not an L1 contract. -->
You cannot deposit any other token. Additional token support requires a new portal contract on
Ethereum, which will be added in future versions.

<!-- NEW: the source never says "Ethereum only" in so many words on this page. guides.md says "Send
only USDC, USDT or DAI, on Ethereum." Add a sentence here if you want the other-chains case
covered. -->

## How much you can move

<!-- CHANGED: was five loose paragraphs, then a bulleted version of the same. Now two paragraphs:
the per-transaction cap, then the shared daily one and what happens when it turns a deposit
away. -->
<!-- CUT: the contract's own limit of 2,583 units, and the note that DAI trades either side of a
dollar so a DAI-denominated cap is not a fixed dollar figure. Neither appears anywhere in the docs
now. -->
Every deposit, every payment and every withdrawal must stay below **2,500 US dollars**. The cap is
on each transaction, not on your balance: you can hold more than that, and move it in separate
transactions. Only deposits warn you first — zk.money stops a deposit that is over the cap before
you send it, while a payment or a withdrawal over the cap fails when you make it.

Deposits also share one limit of **50,000 US dollars per day, across all users**. Every deposit
draws from the same bucket, and it fills again as time passes: there is no daily reset, and no share
reserved for you. If a deposit is larger than the space left, zk.money does not check before it
tries and the Ethereum transaction fails. Your funds stay at the deposit address and are not lost.
Try again later, or send them back to an Ethereum address you control from your activity list.

The caps exist for two reasons. They hold down the loss in the failure described on
[Trust and exit](/docs/trust-and-exit). They are also a launch safeguard, while the system is new.

## What it costs

**Funds in.** Two fixed amounts come out of a deposit. The first pays the relayer that moves your
deposit from its arrival address into the network. The second funds the contract that pays your
network fees. Each one is 0.25 in the deposited token, so about 0.50 US dollars leaves a deposit
before it reaches your balance.

**Funds out.** A withdrawal pays 0.10 to whoever sends the last Ethereum transaction, and
0.25 to the fee contract. Both come out of the amount you withdraw. You receive the rest.

**The swap.** If you deposit USDC or USDT, the deposit contract swaps it to DAI through Curve. You
pay the price of that swap. The swap sets no price floor. You take the market price at that moment,
whatever it is. A deposit of 100 USDC does not become 100 DAI.

<!-- CUT: how the count is held (a private note on Aztec, tied to your account, no server record),
that the iOS app counts per device, and that the count refills the next day. The privacy point and
the refill rule are stated nowhere else now. -->
**Network fees inside zk.money.** No network fees are paid in zk.money today. You get **100 free
transactions per day**.
<!-- MERGED from guides.md "What you pay". -->
<!-- CHANGED: the last sentence read "Sponsorship also stops while the Aztec Network fee is above
the price the contract will pay", which describes the mechanism without telling the reader what it
means for them. The "cannot pay your own fee" consequence comes from trust-and-exit.md's
fee-paying-contract section. -->
A payment, a withdrawal, a paylink and a cancel each use one.

Sponsorship is not guaranteed. It stops while the contract that funds it is empty, and while the
Aztec Network's fee is higher than that contract will pay. You cannot pay a network fee out of your
balance instead, so your transactions wait until sponsorship resumes.

<!-- NEW: the source never states plainly when the user pays Ethereum gas. This paragraph is mine,
built from facts on the guides and security pages. -->
**Ethereum gas.** You pay the gas on your own deposit transaction. You pay gas again only if you do
a job yourself: "Sweep now" on a late deposit, the last transaction of a withdrawal that no relayer
finalises, or sending a failed deposit back to an address you control.

**The tag.** Claiming a tag costs a one-time fee of 10 US dollars. It comes out of your first deposit,
which must be at least 5 US dollars plus the fee. The sign-up flow can waive the fee: see
[Get started](/docs/get-started).

<!-- CUT: two overlapping paragraphs both describing a planned annual subscription that keeps your
tag and covers fees. It is unbuilt, undated and unpriced, and the FAQ's fees entry still mentions
it. -->
There is no charge beyond the amounts above.

The free fee cover is subject to change in the future. There is no date for when it ends.

## Address screening

Ethereum addresses are screened against a sanctions policy using Predicate. The check runs off the
chain.

The wallet you deposit from and the address you withdraw to are both screened.

<!-- CHECK: the source said "The wallet checks the address while you type it", which reads as a
check on every keystroke. Reworded to state only when the check bites. Confirm when it actually
runs — on entry, on blur, or on submit. -->
The check happens before you spend anything, and a blocked address stops you there.

- A blocked deposit wallet reads: "This wallet can't be used to deposit. Connect a different one."
- A blocked withdrawal address reads: "This address can't receive withdrawals."
- If the service does not answer, the wallet says it could not verify the address and offers Retry.
  It does not let you continue.

The relayer applies the same policy when it finishes a withdrawal on Ethereum. A blocked address
means the relayer does not act.

The contract holds no list of addresses. The screening is a policy applied by the zk.money frontend
and the relayer.

## Changing the limits

The caps cannot be raised without a new portal contract. They are fixed in the portal contract when
it is deployed, and nothing can change them afterwards.

A new limit therefore needs a new portal contract, and it needs you to choose to move your funds to
it. The caps are expected to grow as the system spreads across more operators. There is no set date
for when the caps will be changed.
