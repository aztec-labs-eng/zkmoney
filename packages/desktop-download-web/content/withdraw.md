# Withdraw

You can get funds out of zk.money by providing an Ethereum address, or an address on another chain.
The sheet shows **From**, what leaves your zk.money balance, and **To**, what arrives at the
address. The fee is the difference between the two, and the sheet shows it before you confirm.

The Withdraw screen offers two destinations, and lists the wallets you saved:

- **To an Ethereum address.** Any Ethereum address you control. The funds can arrive as DAI, or be
  swapped on the way out to USDC, USDT or ETH. This is also where you withdraw to a fresh address:
  a new address with no history, which zk.money can fund with a little ETH for gas at the same
  time, so you never send it gas from an address of yours. The withdrawal itself is public: its
  amount, time and recipient show on Ethereum. See [Withdrawing to a fresh address](#fresh-address).
- **To your app, card or wallet.** An address on another chain, where the funds arrive as USDC or
  USDT. See [Withdrawing to another chain](#other-chain).

## How to get funds out of zk.money

1. **Choose the destination and enter the address and the amount.** Predicate screens the address
   first, and a blocked address stops the withdrawal here, before anything moves. See
   [Limits](/docs/limits) for how address screening works. If you withdraw as USDC, USDT or ETH,
   the sheet shows an estimate of what arrives after the swap.
2. **Pick a speed.** Standard, or Fast for a small tip. See
   [Fast withdrawals](#faster-withdrawals).
3. **Confirm with your passkey.** The Oxide enclave co-signs, your device computes a zero-knowledge
   proof of the withdrawal, and the amount plus the fees leave your balance on the Aztec Network.
4. **The funds are released to your address on Ethereum.** The Aztec Network proves the block on
   Ethereum, and a relayer sends the transaction that releases the funds and takes the
   [tip](/docs/glossary#tip). The address you entered is fixed when you confirm, so nobody can send
   the funds anywhere else.

The sheet shows an estimated time before you confirm. The release to Ethereum usually takes under
an hour, and zk.money tells you when a stage is taking longer than that.

## <span id="faster-withdrawals"></span>Fast withdrawals

A withdrawal waits for the Aztec Network to prove the block that holds it. The Speed row on the
withdrawal sheet offers two choices, each with its estimated time:

- **Standard.** No tip. The withdrawal is proven in its normal turn.
- **Fast.** You add a prover tip, shown in DAI on the row. The tip goes to the first prover of the
  checkpoint that holds your withdrawal, which gets it proven sooner. The tip is part of the fee,
  listed on the review as the speed-up fee.

zk.money quotes the tip live and only offers Fast when it is certain to save you at least a
minute. When a withdrawal is already as fast as it can be, the row says so and no tip is charged.
Fast is refused if your balance cannot cover the tip, or if the tip would put the withdrawal over
the per-withdrawal cap.

The same choice appears when a payment link is claimed straight to an Ethereum address, and on a
withdrawal to a fresh address.

## <span id="fresh-address"></span>Withdrawing to a fresh address

Withdrawing to an address you already use ties that address's history to the withdrawal on the
public chain. A fresh address has no history, so nothing connects the funds back to you.

1. **Make a new address in your Ethereum wallet.** The Withdraw screen shows where the option is
   in MetaMask, Rabby and Rainbow. Copy the new address.
2. **Paste the address.** zk.money checks it on Ethereum and tells you what it finds: whether it
   has sent transactions, holds ETH or is a contract, whether it funded your zk.money account, and
   whether you withdrew to it before. These are advice, not a block, except that Predicate's
   screening still applies. Token transfers are not checked. You can name the address, and
   zk.money saves it as a contact for next time.
3. **Choose what the funds arrive as, and a gas share.** The funds land as DAI, USDC, USDT or ETH.
   The gas share is $0, $1, $5, $10 or $15 of your balance that lands as ETH alongside the funds,
   $5 by default, or none if the address already holds ETH, so the new address can spend without
   anyone funding it with gas. With no gas share, the address needs ETH from elsewhere before it
   can move the funds, unless the funds themselves arrive as ETH.
4. **Pick a speed, review and confirm with your passkey.** The whole withdrawal, gas share
   included, is one withdrawal under the per-withdrawal cap.

The funds and the gas share travel through a swap escrow on Ethereum, which a relayer runs for you.
If no relayer runs it after the usual wait, the activity list offers to let you run the swap
yourself from an Ethereum wallet you control.

What to watch for:

- **Use each fresh address once.** A second withdrawal to the same address links the two on the
  public chain.
- **Do not withdraw to a contract address on the ETH route.** The gas share arrives as a plain
  transfer, and a contract that rejects ETH would leave the funds stuck at the swap escrow.
- **The address needs ETH to spend.** Without a gas share, and without the funds arriving as ETH,
  the new address holds tokens it cannot move until someone sends it gas, which links it again.

## <span id="other-chain"></span>Withdrawing to another chain

**To your app, card or wallet** sends your funds to an address on another chain, as USDC or USDT.
[Across](/docs/glossary#across) bridges them there from Ethereum.

| Chain | Funds arrive as |
| --- | --- |
| Base | USDC or USDT |
| Arbitrum | USDC or USDT |
| HyperEVM | USDC or USDT |
| World Chain | USDC |
| Avalanche | USDC or USDT |
| Monad | USDC or USDT |
| Plasma | USDT |
| BNB Smart Chain | USDC or USDT |
| ARC | USDC |

1. **Paste the address, or connect your wallet.** Predicate screens the address as for any
   withdrawal.
2. **Choose the chain and the token, and enter the amount.** The review shows about how much
   arrives, the fee split into the withdrawal fee, the bridging fee and any speed-up fee, and the
   estimated time, which includes the bridge.
3. **Pick a speed and confirm with your passkey.** The withdrawal leaves your balance as DAI and is
   released on Ethereum as usual. A relayer then swaps the DAI to USDC or USDT through Curve, and
   Across delivers it to your address on the chain you chose.

A withdrawal to another chain is public, like one to Ethereum: the amount, the time and the
recipient show onchain on Ethereum and on the chain you chose, and Across sees them. Your balance
and your payments inside zk.money stay on the Aztec Network.

## What it costs

The fee is shown on the sheet before you confirm. It comes out of From, so To is From less the fee.
A gas share is the one exception: it leaves your balance beside From, together with what it adds
to the fee.

- **A direct withdrawal as DAI** costs $0.20: $0.10 for the Ethereum transaction that releases
  your funds on the portal side, and $0.10 to top up the fee-paying contract.
- **A withdrawal as USDC, USDT or ETH, and a fresh-address withdrawal with a gas share,** adds the
  swap relayer's tip, priced at the Ethereum gas price at that moment. The sheet says what the tip
  was priced at, and warns you when Ethereum gas is more than a fifth of the amount.
- **A withdrawal to another chain** adds the swap relayer's tip and Across's bridging fee. The
  review lists the bridging fee on its own.
- **Fast** adds the prover tip shown on the Speed row.

## What to watch for

- **Each withdrawal must stay below $5,000, fees included.** zk.money checks this before anything
  is signed and refuses a withdrawal over the cap. MAX on the sheet sends your whole balance,
  capped at the limit, with every fee taken out of it. Read [Limits](/docs/limits) for more details.
- **Withdrawals need a live Oxide enclave to co-sign.** zk.money runs one by default, so there is
  nothing for you to set up. If none is running, withdrawals wait until one is. See
  [Trust model](/docs/trust).

## Troubleshooting failed withdrawals

If a withdrawal does not arrive, one of these is usually the cause. In every case your funds are
still yours.

- **Predicate blocked the withdrawal address, or could not answer.** zk.money refuses the withdrawal
  before anything moves. Your funds stay in your zk.money balance.
- **The fee cannot be read.** The sheet says so and does not let you continue. Check your
  connection and try again.
- **Nobody took the release job.** Your funds have left your zk.money balance and are waiting on
  Ethereum. After the usual wait, zk.money offers to let you send that last transaction yourself,
  from the activity list, with your own gas, and you keep the tip. On a swap route the same offer
  lets you run the swap yourself.
- **The bridge to another chain did not fill.** The withdrawal went through. Across returns the full
  amount to Ethereum as USDC or USDT and charges no bridge fee, but the refund takes several hours.
  Once it is back, the activity list lets you recover the funds.

If none of these is it, Settings in the web wallet has Report a bug, and a
place to send feedback.
