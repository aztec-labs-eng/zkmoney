# Take money out

<!-- SOURCE: guides.md "Take money out", verbatim unless marked. -->

You destroy the amount on Aztec, and somebody releases the same amount on Ethereum.

A withdrawal needs a signature from a live Oxide enclave. Without that signature, the wallet cannot
start one. See [Trust and exit](/docs/trust-and-exit).

## What you need

- An Ethereum address for the money, and an amount above the deductions below and below the cap in
  [Limits and availability](/docs/limits).

## What comes out of the amount you withdraw

- A tip of 0.1 DAI pays whoever sends the last Ethereum transaction. Anybody may do that job, and
  nobody must.
- The portal keeps about 0.25 DAI for the contract that pays your network fees.

<!-- CUT: "A second tip pays for a faster proof, and cuts the wait from about 50 minutes to about 3
minutes. The wallet does not offer it: every withdrawal it makes sets this tip to zero and takes the
slow path." Documents a feature the user cannot use. Restore when the wallet offers it. -->

The address you name receives what is left.

## What happens

1. You enter the Ethereum address and the amount.
2. Predicate screens the address. A blocked address stops the withdrawal here, before anything
   moves.
3. The Oxide enclave co-signs. Your device computes the proof, and you confirm with your passkey.
4. The amount leaves your balance on Aztec.
5. The Aztec network proves the block on Ethereum.
6. Oxide's relayer sends the transaction that releases the money to your address, and takes the tip.

**How long it takes** — The wallet quotes about one hour after the proof, and says so when a stage
takes longer than that.

## If it does not work

- Predicate blocks the address, or cannot answer. The wallet refuses the withdrawal, and nothing
  leaves your balance.
- Nobody takes the release job. The money waits on Ethereum. After one hour the wallet offers to
  send that last transaction yourself, with your own gas, and you keep the tip. Step 4 fixes the
  address, so nobody can send the money elsewhere.
  <!-- ADDED from security-and-exit.md: --> This is in the web wallet and in zk.money Desktop. The
  iOS app, which is not yet released, does not have it.
- Your amount is at or below the deductions. The transaction fails, and the wallet does not stop it
  before it sends.
- <!-- ADDED from limits.md: --> The amount is over the cap. The wallet does not warn you before a
  withdrawal that is over the cap. It fails when you make it.
