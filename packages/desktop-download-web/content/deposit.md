# Deposit

You can get funds into zk.money by sending USDC, USDT, or DAI on Ethereum to a new deposit
address. That includes the deposit that claims your tag: any of the three works.

## What you need

- An active tag. Your first deposit is the one that claims it — see
  [Get started](/docs/get-started).
- USDC, USDT or DAI on Ethereum, in a wallet you control.
- ETH in that wallet, for L1 gas costs. Gas inside zk.money is covered for you; see
  [Limits](/docs/limits).

## How to get funds into zk.money

1. **Open the deposit screen.** Your device computes a new deposit address each time, on its own,
   without asking any server for it. Do not save a deposit address, and do not reuse it. A second
   payment to the same deposit address lowers your privacy. zk.money publishes the address on the
   Aztec Network so a relayer knows to watch it, and shows you the deposit fee before you send
   anything.
2. **Send the funds from your Ethereum wallet.** Send USDC, USDT or DAI to the deposit address,
   and pay the L1 gas on this transaction.
3. **A relayer picks the transaction up.** It deploys the address and moves the funds into the
   shared pool, paying the Ethereum gas itself. USDC and USDT are exchanged for DAI through Curve.
4. **Your balance goes up once Ethereum's message settles on Aztec.** zk.money records the deposit
   before then, but you cannot spend it until it settles.

Deposits should take a few minutes. After 30 minutes without a transaction confirmation, zk.money
treats the deposit as late and offers you the exit described in Troubleshooting below.

## What a deposit costs

A deposit costs $0.35. Of that, $0.25 goes to the relayers who move your deposit into zk.money, to
subsidise their Ethereum gas, and $0.10 tops up the fee-paying contract. The deposit screen shows
the $0.35 as a single number before you send.

Note that USDC and USDT are swapped to DAI on entry, so the Curve exchange rate applies as well.

## What to watch for

- **Each deposit can be up to $2,500, counting what you send, fees included.** zk.money counts 1
  DAI, USDC or USDT as $1 for this limit, a fixed rate rather than a market price. zk.money checks a
  deposit you send from a connected wallet; it cannot check a transfer another wallet sends to the
  address. All deposits also share one deposit capacity across all users. Read
  [Limits](/docs/limits) for more details.
- **Every visit to the deposit screen makes a new address.** Do not save one, and do not use one
  twice: a second payment lowers your privacy.
- **Send only USDC, USDT or DAI, on Ethereum.** Other tokens, and tokens on other networks, may not
  be recoverable.

## Troubleshooting failed deposits

If a deposit does not arrive, one of these is usually the cause:

- **No relayer picked up the transaction.** After 30 minutes, a "Sweep now" option becomes
  available, which allows you to send the transaction from your own Ethereum wallet and pay the
  gas. The pool tip goes to you.
- **The amount is at or below the deposit fee, far above the $2,500 limit (more than the network can
  credit in one deposit), or the address was used before.**
  zk.money marks the deposit recoverable, and you send the funds back out to an Ethereum address
  that you provide.
- **The deposit is larger than the shared deposit capacity left.** Your transfer to the deposit
  address has not failed: the funds stay there, and they cannot be moved in until enough capacity
  has refilled. zk.money cannot promise when that happens. Check again later, or send the funds
  back to an Ethereum address you control from the activity list.

Every exit above needs your own Ethereum wallet and Ether for gas. These exits are in the web wallet
and in zk.money Desktop.
