# Withdraw

You can get money out of zk.money to an Ethereum address, or to another network through a bridge.
You can type the amount to send, which includes every fee, or the amount to receive, and zk.money
works out the other. The review shows the fees before you confirm.

The Withdraw screen offers these destinations:

- **To an Ethereum address.** Any Ethereum address, ideally a new one that has never been used. The
  money can arrive as DAI, or be swapped on the way out to USDC, USDT or ETH, and zk.money can add a
  little ETH at the same time so the address can pay network fees. See
  [Withdrawing to a fresh address](#fresh-address).
- **To your app, card or wallet.** An address on another network, such as Base, Arbitrum or
  HyperEVM, where the money arrives as USDC or USDT. See
  [Withdrawing to another network](#another-network).
- **Saved wallets.** A wallet you used before, or a new one you add with **Connect wallet**.

## How to get funds out of zk.money

1. **Choose the destination and enter the address and the amount.** Predicate screens the address
   first, and a blocked address stops the withdrawal here, before anything moves. See
   [Limits](/docs/limits) for how address screening works. If you withdraw as USDC, USDT or ETH,
   the sheet shows an estimate of what arrives after the swap.
2. **Pick a speed.** Standard, or Fast for a small tip; zk.money picks Fast when it is offered. See
   [Faster withdrawals](#faster-withdrawals).
3. **Confirm with your passkey.** The Oxide enclave co-signs, your device computes a zero-knowledge
   proof of the withdrawal, and the amount plus the fees leave your balance on the Aztec Network.
4. **The funds are released to your address on Ethereum.** The Aztec Network proves the block on
   Ethereum, and a relayer sends the transaction that releases the funds and takes the
   [tip](/docs/glossary#tip). The address you entered is fixed when you confirm, so nobody can send
   the funds anywhere else.

The sheet shows an estimated time before you confirm. The release to Ethereum usually takes under
an hour, and zk.money tells you when a stage is taking longer than that.

## <span id="another-network"></span>Withdrawing to another network

**To your app, card or wallet** on the Withdraw screen sends money to an address on another network,
such as an exchange, a card or your own wallet there. It arrives as USDC or USDT, depending on the
network, and the screen lists the networks it supports.

1. **Choose the network, the token, the address and the amount.** The review shows the withdrawal
   fee and the bridging fee before you confirm.
2. **Confirm with your passkey.** The amount and the fees leave your balance, and the withdrawal is
   released on Ethereum like any other.
3. **Across, a bridge, delivers it to the other network.** The status shows how many minutes this
   should take.

If the route expires before Across fills it, no bridging fee is charged and the money waits on
Ethereum. Recover it from Activity.

## <span id="faster-withdrawals"></span>Faster withdrawals

A withdrawal waits for the Aztec Network to prove the block that holds it. The Speed row on the
withdrawal sheet offers two choices, each with its estimated time:

- **Standard.** No tip. The withdrawal is proven in its normal turn.
- **Fast.** You add a prover tip, shown in DAI on the row. The tip goes to the first prover of the
  checkpoint that holds your withdrawal, which gets it proven sooner. The review lists it as
  **Speed-up fee**, inside the amount you send.

zk.money quotes the tip live and only offers Faster when it is certain to save you at least a
minute. When a withdrawal is already as fast as it can be, the row says so and no tip is charged.
Faster is refused if your balance cannot cover the tip, or if the tip would put the withdrawal over
the per-withdrawal cap.

The same choice appears when a payment link is claimed straight to an Ethereum address, and on a
withdrawal to a fresh address.

## <span id="fresh-address"></span>Withdrawing to a fresh address

Withdrawing to an address you already use connects the withdrawal to its earlier activity. A new address avoids that link, but [the amount and time are still public](/docs/privacy).

1. **Make a new address in your Ethereum wallet.** The Withdraw screen shows where the option is
   in MetaMask, Rabby and Rainbow. Copy the new address.
2. **Paste the address.** zk.money checks it on Ethereum and tells you what it finds: whether it
   has sent transactions, holds ETH or is a contract, whether it funded your zk.money account, and
   whether you withdrew to it before. These are advice, not a block, except that Predicate's
   screening still applies. Token transfers are not checked. You can name the address, and
   zk.money saves it as a contact for next time.
3. **Choose what the funds arrive as, and a gas share.** The funds land as DAI, USDC, USDT or ETH.
   The gas share is $0, $1, $5, $10 or $15 of your balance that lands as ETH alongside the funds,
   $5 by default, so the new address can spend without anyone funding it with gas. With no gas
   share, the address needs ETH from elsewhere before it can move the funds, unless the funds
   themselves arrive as ETH.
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

## <span id="donate"></span>Donating from a donation link

A donation link opens a page on zk.money that names who receives the money. Anyone can open it, log
in or create an account, and donate from their balance.

1. **Pick an amount.** Choose $10, $50 or $100, or **Other** for an amount up to the per-withdrawal
   cap less the fee. Some recipients ask you to agree to their donation terms first.
2. **Review and confirm with your passkey.** A donation is a withdrawal: it arrives as DAI at the
   recipient's Ethereum address, at the standard speed, and costs the usual withdrawal fee.

The recipient sees the amount, not who sent it. A link can name any address, so zk.money marks the
recipients it has checked **Verified by zk.money** and warns you about every other one. Check the
address before you donate to an unverified recipient.

## What it costs

The fee is shown on the review before you confirm, and comes out of the amount you send.

- **A direct withdrawal as DAI** costs $0.20: $0.10 for the Ethereum transaction that releases
  your funds on the portal side, and $0.10 to top up the fee-paying contract.
- **A withdrawal as USDC, USDT or ETH, and a fresh-address withdrawal with a gas share,** adds the
  swap relayer's tip, priced at the Ethereum gas price at that moment.
- **Fast** adds the prover tip shown on the Speed row.

## What to watch for

- **Each withdrawal must stay below $5,000, fees included.** zk.money checks this before anything
  is signed and refuses a withdrawal over the cap. MAX on the sheet is your whole balance, capped
  at the limit; the fees come out of it. Read [Limits](/docs/limits) for more details.
- **Withdrawals need a live Oxide enclave to co-sign.** zk.money runs one by default, so there is
  nothing for you to set up. If none is running, withdrawals wait until one is, or you
  [run your own](/docs/exit#own-enclave).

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

If none of these is it, Settings in the web wallet has Report a bug, and a
place to send feedback.
