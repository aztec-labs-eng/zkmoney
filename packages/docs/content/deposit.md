# Deposit

You can get funds into zk.money by sending USDC, USDT, or DAI on Ethereum to a new deposit
address. That includes the deposit that claims your tag, which any of the three covers.

The Deposit screen also offers **Connect wallet**, to deposit from a wallet you connect instead of
copying an address, and **Bridge in privately**, to deposit from another network. See
[Deposit from another network](#another-network).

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
   shared pool, paying the Ethereum gas itself. USDC is swapped through Maker's LitePSM. USDT is swapped to DAI through Curve.
4. **Your balance goes up once Ethereum's message settles on Aztec.** zk.money records the deposit
   before then, but you cannot spend it until it settles.

Deposits should take a few minutes. If no relayer has moved your deposit 4 minutes after it
arrives, zk.money shows it as taking longer than usual and offers you the exits described in
Troubleshooting below.

## What a deposit costs

A deposit costs $0.40. Of that, $0.25 goes to the relayer that moves your deposit into zk.money,
to cover its Ethereum network fee, and $0.15 tops up the fee-paying contract. The deposit screen
shows the $0.40 as a single Fee before you send.

Note that USDC and USDT are swapped to DAI on entry, USDC through Maker's LitePSM and USDT through
Curve, so the rate of that swap applies as well.

## What to watch for

- **Each deposit must be at least $1 and stay below $5,000.** All deposits share a daily system
  limit as well. Read [Limits](/docs/limits) for more details.
- **Every visit to the deposit screen makes a new address.** Do not save one, and do not use one
  twice. A second payment lowers your privacy.
- **Send only USDC, USDT or DAI, on Ethereum.** Other tokens, and tokens on other networks, may not
  be recoverable.

## <span id="another-network"></span>Deposit from another network

A deposit address works on Ethereum only. To deposit from another network, choose **Bridge in
privately** on the Deposit screen and connect the wallet that holds the money there. The screen
lists the networks it supports, such as Base and Arbitrum.

1. **Choose the network, the token and the amount.** The review shows the bridging fee, the deposit
   fee and about how many minutes the money takes to arrive.
2. **Confirm in your wallet.** Your wallet may ask you to switch to that network and to approve the
   token first. It then sends the money through Across, a bridge, to a new deposit address of yours
   on Ethereum.
3. **The deposit goes on as usual.** Across carries USDC and USDT as they are, and swaps any other
   token to USDC on the way. From the deposit address on, the steps, the fee and the limits are
   those of any deposit.

You can close the sheet while the money is on its way, and zk.money tells you when it arrives.
**Bridge in privately** is not offered in zk.money Desktop, or for the deposit that claims your
tag.

## Troubleshooting failed deposits

If a deposit does not arrive, one of these is usually the cause:

- **No relayer picked up the transaction.** After 4 minutes, a "Sweep now" option becomes
  available, which allows you to send the transaction from your own Ethereum wallet and pay the
  network fee. The [tip](/docs/glossary#tip) goes to you. Sweeping it yourself is less private: it
  publicly links your Ethereum wallet to the deposit.
- **The amount is at or below the deposit fee, or above the cap.** zk.money marks the deposit
  recoverable, and you send it back out to an Ethereum address that you provide. A second payment
  to an address you used before is not lost: zk.money publishes the address again so a relayer
  moves it in.
- **The deposit is larger than the space left in the shared daily limit.** The Ethereum transaction
  fails and your funds stay at the deposit address. They are not lost. Try again later, or send
  them back to an Ethereum address you control from the activity list.

Every exit above needs your own Ethereum wallet and Ether for gas. These exits are in the web wallet
and in zk.money Desktop.

If none of these is it, Settings in the web wallet has Report a bug, and a
place to send feedback.
