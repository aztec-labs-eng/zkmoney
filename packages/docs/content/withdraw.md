# Withdraw

Users can withdraw funds from a zk.money private balance to an Ethereum address or to another chain through a bridge. Users enter either the amount to send (including fees) or the amount to receive, and zk.money quotes every fee before confirmation.

## Withdraw to Ethereum

Every withdrawal must stay below $5,000, fees included; see [Limits](/docs/limits). [Predicate](/docs/glossary#predicate) screens the destination address before anything moves.

1. Open **Withdraw** from **Accounts**, **Wallet** or **Payments**.
2. Choose **To an Ethereum address** or a wallet under Saved wallets (or select **Connect wallet**).
3. Enter the address, asset (DAI, USDC, USDT or ETH) and amount.
4. Pick a speed, select **Withdraw privately** and confirm with the passkey.

An [Oxide enclave](/docs/glossary#enclave) co-signs the withdrawal, the device generates a proof and the funds leave [the Aztec Network](/docs/glossary#aztec-network). Once the Aztec Network proves the block on Ethereum, an [Oxide relayer](/docs/glossary#oxide-relayer) releases the funds to the fixed address and takes the [tip](/docs/glossary#tip). Release usually takes under an hour.

## <span id="fresh-address"></span>Withdraw to a fresh address

Withdrawing to a previously used Ethereum address links its public history to the withdrawal. Use each fresh address once, and avoid sending ETH to contracts that reject plain ETH transfers.

1. Create a new Ethereum address in MetaMask, Rabby or Rainbow and paste it on **Withdraw**.
2. Review zk.money's address checks (prior activity, ETH balance, contract status and prior zk.money use) and optionally name it.
3. Choose DAI, USDC, USDT or ETH and an optional ETH gas share (**None**, $1, $5, $10 or $15; $5 by default) so the new address can pay Ethereum fees.
4. Pick a speed, review and confirm with the passkey.

## <span id="another-network"></span>Withdraw to another network

**To your app, card or wallet** sends USDC or USDT to another supported chain such as Base, Arbitrum or HyperEVM. For ether.fi Cash accounts, **Withdraw** also offers **Withdraw to ether.fi** as a dedicated option.

1. Open **Withdraw** and select **To your app, card or wallet**.
2. Choose the network, token, destination address and amount.
3. Review the withdrawal and cross-chain fees, then confirm with the passkey.

After release on Ethereum, Across delivers the funds to the target chain. If the route expires before filling, no cross-chain fee is charged and users can recover the funds from **Activity**.

## <span id="faster-withdrawals"></span>Faster withdrawals

The Speed row offers **Standard** (no prover tip) or **Fast** (adds a Speed-up fee tip to incentivise faster proving). zk.money offers **Fast** only when it saves at least one minute and stays within the user's balance and the $5,000 cap. The same choice applies to fresh-address withdrawals and paylink claims to Ethereum.

## <span id="donate"></span>Donate from a donation link

Opening a donation link lets users donate DAI privately without revealing their identity to the recipient. Check the address whenever a page lacks the Verified by zk.money badge.

1. Choose $10, $50, $100 or **Other** (up to the cap less fees) and accept any recipient terms.
2. Select **Donate** and confirm with the passkey.

## Fees and troubleshooting

A direct DAI withdrawal costs $0.20 ($0.10 release tip and $0.10 for the [fee-paying contract](/docs/glossary#fee-paying-contract)). Swaps to USDC, USDT or ETH and ETH gas shares add a swap relayer tip priced at live Ethereum gas. Withdrawals require a live Oxide enclave; see [Trust model](/docs/trust).

- Blocked address: Predicate refused it and funds remain in the private balance.
- Fee unavailable: check the internet connection and retry.
- Delayed release or swap: after the usual wait, **Activity** lets users finish the release or swap from an Ethereum wallet and keep the tip. For other issues, select **Report a bug** in **Settings**.
