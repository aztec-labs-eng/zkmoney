# Getting funds into zk.money

<!-- SOURCE: guides.md "Put money in", verbatim unless marked. Sections renamed and the loose
paragraphs after the numbered list grouped under "What a deposit costs" and "What to watch for", to
match the shape of Get started. -->

You can get funds into zk.money by sending USDC, USDT, or DAI on Ethereum to a new deposit
address.

## What you need

- An active tag.
- USDC, USDT or DAI on Ethereum, in a wallet you control.
- ETH in that wallet, for L1 gas costs. Gas inside zk.money is covered for you; see
  [Limits and availability](/docs/limits).

## How to get funds into zk.money

<!-- CHANGED: was seven steps that mixed three things you do with four things the system does, at
the same level. Now four steps on the spine of what you do, with the machinery folded into the step
it belongs to. No fact is dropped: the address derivation, the Aztec publish, the fee display, the
relayer, the Curve swap and the settlement wait are all still here. -->
1. **Open the deposit screen.** Your device computes a new deposit address on its own, without
   asking any server for it. zk.money publishes the address on the Aztec Network so a relayer knows
   to watch it, and shows you the deposit fee before you send anything.
2. **Send the funds from your Ethereum wallet.** Send one of those tokens to the deposit address,
   and pay the L1 gas on this transaction.
3. **A relayer picks the transaction up.** It deploys the address and moves the money into the
   shared pool, paying the Ethereum gas itself. USDC and USDT are exchanged for DAI through Curve.
4. **Your balance goes up once Ethereum's message settles on Aztec.** zk.money records the deposit
   before then, but you cannot spend it until it settles.

<!-- CHECK: "should take a few minutes" is supplied copy and is a new claim. guides.md said "We do
not publish a figure yet", and it is the only timing figure on the page. Confirm it before this
publishes, because a reader will time their deposit against it. -->
Deposits should take a few minutes. After 30 minutes without a transaction confirmation, zk.money
treats the deposit as late and offers you the exits in Troubleshooting below.

## What a deposit costs

<!-- MOVED here from step 3, where the sentence read "at that moment's price, so 100 USDC does not
become 100 DAI". It is a cost, so it belongs with the other two. The "100 USDC does not become 100
DAI" illustration is now gone from the page; the swap itself is still described in step 3. -->
Every deposit pays two fixed fees, each 0.25 in the token you deposited — about 0.50 US dollars in
total. One goes to the relayer that moves your deposit; the other tops up the contract that covers
your network fees inside zk.money. The deposit screen shows them as a single number before you
send.

Note that USDC and USDT are swapped to DAI on entry, so the Curve exchange rate applies as well.

## What to watch for

<!-- CHANGED, first bullet: was "below 2,583 DAI, which is about 2,500 US dollars", the guides.md
wording. Every page now states 2,500 US dollars; the 2,583-unit contract limit is a parenthetical
on limits.md only. -->
<!-- TODO, third bullet: recovering a stray token "by hand" has no procedure anywhere in these
docs and nothing to link to. The recovery kit on Trust and exit is a different thing (it re-derives
your own deposit addresses, and is not built). These docs also name no support contact at all. So
this needs one of: a procedure here, a support route, or an honest "may not be recoverable". -->
<!-- CUT from these three bullets, each fact still covered under Troubleshooting: "so a deposit can
fail because other people filled it first. It fills again over time"; "and zk.money may not be able
to move it"; "Any other token stays at the address". -->
- **Each deposit must stay below 2,500 US dollars.** All deposits share a daily system limit as
  well. Read [Limits and availability](/docs/limits) for more details.
- **Every visit to the deposit screen makes a new address.** Do not save one, and do not use one
  twice: a second payment lowers your privacy.
- **Send only USDC, USDT or DAI, on Ethereum.** You may be forced to recover any other tokens sent
  to this address by hand.

## Troubleshooting failed deposits

<!-- ADDED from limits.md, third bullet; guides.md does not list this failure. -->
If a deposit does not arrive, one of these is usually the cause:

- **No relayer picked up the transaction.** After 30 minutes, a "Sweep now" option becomes
  available, which allows you to send the transaction from your own Ethereum wallet and pay the
  gas. The pool tip goes to you.
- **The amount is at or below the deposit fee, or above the cap, or the address was used before.**
  zk.money marks the deposit recoverable, and you send the money back out to an Ethereum address
  that you name.
- **The deposit is larger than the space left in the shared daily limit.** The Ethereum transaction
  fails and your money stays at the deposit address. It is not lost: try again later, or send it
  back to an Ethereum address you control from the activity list.

<!-- CHANGED from "Both exits", which counted two while the list had three routes out. -->
<!-- TODO: which platforms have these exits? security-and-exit.md says the iOS app has "the deposit
exit only", but it is not clear whether that means "Sweep now", the recoverable-deposit return, or
both. -->
Every exit above needs your own Ethereum wallet and Ether for gas.
