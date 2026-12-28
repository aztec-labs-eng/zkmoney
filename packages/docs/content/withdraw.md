# Withdraw

You can withdraw from your zk.money balance to an address on Ethereum, or to an exchange, card or
wallet on another network.

Withdrawals are public on Ethereum. Ethereum shows each withdrawal's amount, token, destination and
time, but not your tag. See [Privacy](/docs/privacy).

## Withdraw to Ethereum

1. Select **Withdraw**, then **To an Ethereum address**.
2. Paste the address.
3. Enter the amount and choose the token you want to receive: USDC (the default), DAI, USDT or ETH.
4. Choose how much ETH to add for the address's network fees.
5. Choose a speed. See [Faster withdrawals](#faster-withdrawals).
6. Check the fees and the estimated time, then confirm with your passkey.

The wallet checks the address with [Predicate](/docs/glossary#predicate) before any funds move. If
the address is blocked, the withdrawal stops. See [Address screening](/docs/address-screening).

<span id="fresh-address"></span>To keep your withdrawals from being linked to each other, withdraw
to a new address and use it once. A new address has no ETH for network fees, so add some in step 4.

A donation link uses the same steps and withdraws DAI to the address in the link. zk.money marks the
recipients it has checked as "Verified by zk.money".

## Withdraw to another network

You can withdraw USDC or USDT straight to an exchange, card or wallet on another network, such as
Base, Arbitrum, Optimism, Polygon or HyperEVM. The withdraw screen lists every supported network.

1. Select **Withdraw**, then **To your app, card or wallet**.
2. Choose the network and the token.
3. Paste the address and enter the amount.
4. Check the fees, then confirm with your passkey.

The withdrawal goes to Ethereum first, and then Across bridges it to the other network. If Across
does not complete the bridge in time, it charges no bridging fee and your funds wait on Ethereum.
Recover them from **Activity**.

## Swaps and bridges

Your balance leaves the Aztec Network as DAI. If a withdrawal swaps to another token, adds ETH or
goes to another network, the Ethereum transaction that releases it does that step. A relayer sends
that transaction, and the [fee-paying contract](/docs/glossary#fee-paying-contract) pays the
relayer.

If no relayer sends it after the usual wait, **Activity** offers **Finalize manually**. Send it from
your own Ethereum wallet and pay the gas, or recover the DAI to an Ethereum address. Sending it
yourself links that wallet to the withdrawal, so do it only when you need to.

## <span id="faster-withdrawals"></span>Faster withdrawals

A withdrawal arrives once the Aztec Network proves the block that holds it. **Standard** adds no
tip. **Fast** pays a prover tip so the block is proven sooner. zk.money offers **Fast** only when the
tip saves time and your [network fee allowance](/docs/fees) covers the withdrawal.

## What it costs

zk.money deducts the fees from the amount you withdraw.

- You pay $0.20 for each withdrawal. The fee tops up the [fee-paying
  contract](/docs/glossary#fee-paying-contract), which pays the relayer that releases your funds on
  Ethereum.
- If you swap, you also pay the price of the swap. If you withdraw to another network, you also pay
  Across's bridging fee.
- If you choose **Fast**, you also pay the prover tip.

Each withdrawal, including fees, must be under $5,000. See [Limits](/docs/limits).

## Troubleshooting failed withdrawals

In each of these cases, your funds stay yours.

- Predicate blocked the address or did not respond. The wallet stops the withdrawal before any funds
  move.
- The fee does not load. Check your connection and try again.
- No relayer finished the withdrawal. After the usual wait, **Activity** offers **Finalize
  manually**. Send the final transaction from your own Ethereum wallet and pay the gas.
- No [Oxide enclave](/docs/glossary#enclave) is running. Withdrawals wait until one is, or you can
  [run your own](/docs/exit#own-enclave).

Report any other problem from **Settings** > **Report a bug**.
