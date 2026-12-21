# Withdraw

A withdrawal moves funds from a zk.money balance to an address on Ethereum or on another network.
The review shows every fee and the estimated time before the user confirms.

Ethereum shows each withdrawal's amount, token, destination and time, but not the user's tag. See
[Privacy](/docs/privacy).

## Withdraw to Ethereum

1. Select **Withdraw**, then **To an Ethereum address**.
2. Paste the address.
3. Enter the amount. It arrives as USDC, which more exchanges accept than DAI, unless you pick DAI,
   USDT or ETH.
4. Choose how much ETH to add for the address's network fees.
5. Choose a speed and confirm with the passkey.

<span id="fresh-address"></span>Using a fresh address is good hygiene to avoid linking withdrawals.
Use each new address once. Fresh addresses need ETH so it's a good idea to send some with the
withdrawal.

[Predicate](/docs/glossary#predicate) screens every address first. A blocked address stops the
withdrawal before any funds move.

A donation link uses the same flow and withdraws DAI to the address the link names. zk.money marks
the recipients it has checked as "Verified by zk.money".

## Withdraw to another network

zk.money also withdraws to other networks, such as Base, Arbitrum, Optimism, Polygon and HyperEVM.
This sends funds straight to an exchange, a card or a wallet on that network. The funds arrive as
USDC or USDT, and the screen lists every supported network.

1. Select **Withdraw**, then **To your app, card or wallet**.
2. Choose the network, the token, the address and the amount.
3. Confirm with the passkey.

The withdrawal reaches Ethereum like any other, then Across bridges it to the other network. If
Across does not fill the route in time, it charges no bridging fee and the funds wait on Ethereum.
Recover them from **Activity**.

## Swaps and bridges

Funds leave the Aztec Network as DAI. A withdrawal that swaps to another token, adds ETH or bridges
to another network passes through a [swap escrow](/docs/glossary#swap-escrow) on Ethereum. A relayer
runs the escrow and earns a tip.

If no relayer runs the escrow after the usual wait, **Activity** offers **Run swap manually**. The
user then runs it from an Ethereum wallet, pays the gas and keeps the tip. (Note: this links the
wallet you use to the withdrawal, only use when necessary.)

## <span id="faster-withdrawals"></span>Faster withdrawals

A withdrawal waits for the Aztec Network to prove the block that holds it. **Standard** adds no tip.
**Fast** adds a prover tip so the block is proven sooner, reducing the time of the withdrawal.
zk.money offers Fast only when it can guarantee that time can be saved.

## What it costs

Fees come out of the amount sent.

- A withdrawal as DAI or USDC costs $0.20, split between the release on Ethereum and the
  [fee-paying contract](/docs/glossary#fee-paying-contract).
- A swap, added ETH or a bridge adds the relayer's tip at the current Ethereum gas price. A bridge
  also adds the bridging fee.
- Fast adds the prover tip.

Each withdrawal, fees included, must stay below $5,000. See [Limits](/docs/limits).

## Troubleshooting failed withdrawals

In each case below, the funds still belong to the user.

- Predicate blocked the address or did not answer. zk.money stops the withdrawal before any funds
  move.
- The fee does not load. Check the connection and try again.
- No relayer released the withdrawal. After the usual wait, **Activity** offers **Finalize
  manually**. The user sends the release from an Ethereum wallet and keeps the tip.
- No [Oxide enclave](/docs/glossary#enclave) is running. Withdrawals wait until one is, or the user
  can [run their own](/docs/exit#own-enclave).

Report any other problem from **Settings** > **Report a bug**.
