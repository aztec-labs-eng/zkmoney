# Put money in

<!-- SOURCE: guides.md "Put money in", verbatim unless marked. -->

You send a dollar token on Ethereum to a new address that only you can compute.

## What you need

- An active tag.
- USDC, USDT or DAI on Ethereum, in a wallet you control.
- Ether in that wallet, for gas.

## What happens

1. You open the deposit screen. Your device computes a new deposit address, and asks no server for
   it.
2. The wallet publishes the address on the Aztec network, so a relayer knows to watch it.
3. The wallet shows the deposit fee.
4. You send the token to the address, one time, from your Ethereum wallet.
5. Oxide's relayer deploys the address and moves the money into the shared pool. Oxide pays the
   Ethereum gas.
6. The pool exchanges USDC or USDT for DAI through Curve. You pay that exchange, at the price of
   that moment, so 100 USDC does not become 100 DAI.
7. The wallet records the deposit. The money is not spendable until the message from Ethereum
   settles on Aztec. Your balance goes up then.

Two fixed amounts also come out of a deposit. One pays the relayer that moves it, and one funds the
contract that pays your network fees. Each is 0.25 in the deposited token, so about 0.50 US dollars
leaves a deposit. The deposit screen shows both as one number before you send.

Each deposit must stay below 2,583 DAI, which is about 2,500 US dollars. All deposits share one
daily limit as well, so a deposit can fail because other people filled it first. It fills again over
time. Read [Limits and availability](/docs/limits).

<!-- CONFLICT: guides.md and how-it-works.md tell the user the limit is 2,583 DAI. limits.md says
"Treat 2,500 as your limit. Do not plan on the gap." Kept the guides wording here because it is the
source for this page; pick one number for every page. -->

Each visit to the deposit screen makes a new address. Do not save one, and do not use one twice: a
second payment lowers your privacy, and the wallet may not be able to move it.

Send only USDC, USDT or DAI, on Ethereum. Any other token stays at the address, and you recover it
by hand.

<!-- TODO: "you recover it by hand" needs a procedure or a "contact us". -->

**How long it takes** — We do not publish a figure yet. The wallet treats a deposit as late after 30
minutes, and then offers the exits below.

## If it does not work

- No relayer moves the money. After 30 minutes the wallet offers "Sweep now". You send that
  transaction from your own Ethereum wallet and pay the gas. The pool tip goes to you.
- The amount is at or below the deposit fee, or above the cap, or the address was used before. The
  wallet marks the deposit recoverable, and you send the money back out to an Ethereum address that
  you name.
- <!-- ADDED from limits.md; guides.md does not list this failure. --> The deposit is larger than
  the space left in the shared daily limit. The Ethereum transaction fails. Your money stays at the
  deposit address. It is not lost. You can try again later, or you can send it back to an Ethereum
  address you control from the activity list.

Both exits need your own Ethereum wallet and Ether for gas.

<!-- TODO: which platforms have these two exits? security-and-exit.md says the iOS app has "the
deposit exit only", but it is not clear whether that means "Sweep now", the recoverable-deposit
return, or both. -->
