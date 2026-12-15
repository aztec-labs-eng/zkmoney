# Deposit

Users fund a zk.money private balance by sending USDC, USDT or DAI on Ethereum to a single-use [deposit address](/docs/glossary#deposit-address), connecting an Ethereum wallet or depositing from another chain. Deposits from Ethereum are public transactions on Ethereum.

## What users need

- An active [tag](/docs/glossary#tag). The opening deposit claims the tag; see [Get started](/docs/get-started).
- USDC, USDT or DAI in a wallet the user controls.
- ETH in that wallet to pay the Ethereum network fee. Users pay no Ethereum gas on payments inside zk.money; see [Limits](/docs/limits).

## Deposit on Ethereum

Do not save or reuse a deposit address, as a second payment to the same address reduces privacy.

1. Open **Deposit** from **Accounts**, **Wallet** or **Payments**.
2. Choose **Show deposit address** to copy a fresh address, or select **Connect wallet** to send directly from a browser wallet.
3. Send USDC, USDT or DAI on Ethereum and pay the Ethereum network fee.
4. Wait a few minutes for an [Oxide relayer](/docs/glossary#oxide-relayer) to move the funds into the shared pool and for Ethereum's message to settle on [the Aztec Network](/docs/glossary#aztec-network).

The user's device computes each deposit address locally without asking a server. USDC swaps to DAI through Maker's LitePSM, and USDT swaps to DAI through Curve. Deposits appear in **Activity** right away and become spendable once settled.

## <span id="another-network"></span>Deposit from another network

A deposit address works on Ethereum only. To deposit from another supported chain such as Base or Arbitrum, use the web wallet (**Deposit from another chain** is not available in the desktop app or for the opening tag deposit).

1. Open **Deposit** and select **Deposit from another chain**.
2. Connect the wallet holding the funds and choose the network, token and amount.
3. Review the bridging fee, deposit fee and estimated arrival time.
4. Confirm the network switch, token approval and transfer in the connected wallet.

Across bridges USDC and USDT directly, swaps other supported tokens to USDC on the way and delivers the funds to a fresh deposit address on Ethereum. From there, normal deposit fees and limits apply. Users can close the sheet while the transfer is in flight.

## Costs and limits

A deposit costs $0.40, shown before sending: $0.25 goes to the Oxide relayer for its Ethereum network fee, and $0.15 tops up the [fee-paying contract](/docs/glossary#fee-paying-contract). USDC and USDT deposits also reflect the Maker LitePSM or Curve swap rate to DAI.

Each deposit must be at least $1 and below $5,000, within the shared daily deposit limit. See [Limits](/docs/limits). Send only USDC, USDT or DAI on Ethereum, as other tokens or chains require manual recovery and may not be recoverable.

## Troubleshooting failed deposits

- No Oxide relayer picked up the deposit: after 4 minutes, **Activity** offers **Finish deposit**. Submitting it from an Ethereum wallet sends the funds into the private balance and pays the [tip](/docs/glossary#tip) to that wallet, though it publicly links that Ethereum wallet to the deposit.
- Amount below the fee or above the cap: **Activity** marks the deposit recoverable and offers **Recover to an Ethereum address**. A second payment to a previously used deposit address is not lost; zk.money republishes the address so an Oxide relayer sweeps it.
- Shared daily limit reached: the Ethereum transaction fails and funds stay at the deposit address. Retry later or recover them from **Activity**.

Every exit above requires an Ethereum wallet with ETH for gas and works in both the web wallet and the desktop app. For unresolved issues, select **Report a bug** in **Settings**.
