# Deposit

You can get funds into zk.money by sending USDC, USDT, or DAI on Ethereum to a new deposit
address. That includes the deposit that claims your tag, which any of the three covers. Once your
tag is active, you can also bridge funds in from another chain; see
[Bridging in from another chain](#bridge-in).

## What you need

- An active tag. Your first deposit is the one that claims it — see
  [Get started](/docs/get-started).
- USDC, USDT or DAI on Ethereum, in a wallet you control.
- ETH in that wallet, for L1 gas costs. Gas inside zk.money is covered for you; see
  [Limits](/docs/limits).

## How to get funds into zk.money

1. **Open Deposit and choose Show deposit address,** then the token. A **Deposit privately** step
   shows the fee, the minimum deposit and the limit right now; choose **Continue** to see the
   address. Your device computes the address on its own, without asking any server for it, and
   each visit gives you one that nobody has been shown before. Do not save a deposit address, and
   do not reuse it. A second payment to the same deposit address lowers your privacy. zk.money
   publishes the address on the Aztec Network so a relayer knows to watch it.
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
subsidize their Ethereum gas, and $0.10 tops up the fee-paying contract. The deposit screen shows
the $0.35 as a single number before you send.

Note that USDC and USDT are swapped to DAI on entry, so the Curve exchange rate applies as well.

## What to watch for

- **Each deposit must stay below $5,000.** All deposits share a daily system limit as well. Read
  [Limits](/docs/limits) for more details.
- **Every visit to the deposit screen gives you a new address.** Do not save one, and do not use
  one twice. A second payment lowers your privacy.
- **Send only USDC, USDT or DAI, on Ethereum.** Other tokens, and tokens on other networks, may not
  be recoverable. To deposit from another network, use **Bridge in privately** instead.

## <span id="bridge-in"></span>Bridging in from another chain

**Bridge in privately** on the Deposit screen moves funds from your own wallet on another chain into
zk.money. [Across](/docs/glossary#across) bridges them to a fresh deposit address on Ethereum, and
the deposit then goes through as described above.

You can bridge in from these chains:

| Chain | Tokens you can send |
| --- | --- |
| Base | USDC, USDT, DAI, ETH |
| Arbitrum | USDC, USDT, DAI, ETH |
| HyperEVM | USDC, USDT |
| World Chain | USDC, ETH |
| Avalanche | USDC, USDT, DAI, ETH |
| Monad | USDC, USDT, ETH |
| Plasma | USDT |
| MegaETH | USDT |
| BNB Smart Chain | USDC, USDT, DAI |
| ARC | USDC |

1. **Choose Bridge in privately,** then the chain and the token, and connect the wallet that holds
   them.
2. **Enter the amount.** The review shows what you send, about how much DAI arrives, the fee split
   into the bridging fee and the deposit fee, and the estimated time.
3. **Approve the transfer in your wallet.** Your wallet switches to the chain you send from, and you
   sign any token approval and then the bridge transaction there. You pay that chain's gas.
4. **Across delivers the funds to your deposit address,** and they arrive in your balance as DAI.
   Across swaps DAI and ETH to USDC on the chain you send from. USDC and USDT are then swapped to
   DAI through Curve on Ethereum.

What to watch for:

- **Bridging in is not available for the deposit that claims your tag, or in zk.money Desktop.**
  Use a deposit address for those.
- **The $5,000 cap counts what leaves your wallet,** at the price of the bridge quote.
- **If the bridge does not deliver in time,** Across returns the funds to your wallet on the chain
  you sent from, sometimes as a different token. The refund takes several hours. The sheet tells you
  which token, and you can try again once the funds are back.
- **The bridge is public.** The amount, the time and your wallet's address show onchain on the chain
  you send from. Across's delivery to your deposit address shows on Ethereum and names that wallet
  as the depositor, and Across sees both legs. What stays private is the same as for any deposit:
  once the funds arrive, your balance and your payments are on the Aztec Network, and no amount or
  name from them reaches a public chain. See [Privacy](/docs/privacy).

## Troubleshooting failed deposits

If a deposit does not arrive, one of these is usually the cause:

- **No relayer picked up the transaction.** After 30 minutes, a "Sweep now" option becomes
  available, which allows you to send the transaction from your own Ethereum wallet and pay the
  gas. The [tip](/docs/glossary#tip) goes to you.
- **The amount is at or below the deposit fee, or above the cap, or the address was used before.**
  zk.money marks the deposit recoverable, and you send the funds back out to an Ethereum address
  that you provide.
- **The deposit is larger than the space left in the shared daily limit.** The Ethereum transaction
  fails and your funds stay at the deposit address. They are not lost. Try again later, or send
  them back to an Ethereum address you control from the activity list.

Every exit above needs your own Ethereum wallet and Ether for gas. These exits are in the web wallet
and in zk.money Desktop.

If none of these is it, Settings in the web wallet has Report a bug, and a
place to send feedback.
