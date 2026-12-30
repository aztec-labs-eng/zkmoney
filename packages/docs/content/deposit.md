# Deposit

You add funds to a zk.money private balance by sending USDC, USDT, DAI or ETH on Ethereum to a
single-use [deposit address](/docs/glossary#deposit-address). ETH lands in
[Investments](/docs/investments). To deposit from another chain, connect a wallet. The deposit goes
through [Across](https://across.to/).

## What you need

- An active [tag](/docs/glossary#tag). The opening deposit claims the tag. See
  [Get started](/docs/get-started).
- USDC, USDT, DAI or ETH on Ethereum, or on another supported chain.

## <span id="how-to-deposit"></span>How to deposit

Do not save or reuse a deposit address. A second payment to the same address reduces privacy.

A deposit address accepts USDC, USDT, DAI or ETH on Ethereum only. From another supported chain,
such as Base or Arbitrum, choose **Deposit from another chain**. It is not available in the desktop
app or while claiming a tag. ETH bridged from Base, Arbitrum or World Chain also lands in
Investments.

1. Open **Deposit** from **Accounts**, **Wallet** or **Payments**.
2. Send the funds in one of these ways:
   - **Show deposit address.** Copy a fresh address and send USDC, USDT, DAI or ETH to it on
     Ethereum.
   - **Connect wallet.** Send USDC, USDT or DAI from a connected Ethereum wallet.
   - **Deposit from another chain.** Connect the wallet that holds the funds and choose the network,
     token and amount. Review the bridging fee, deposit fee and estimated arrival time, then confirm
     the network switch, token approval and transfer. You can close the sheet while that transfer
     is in flight.
3. Wait up to a few minutes while an [Oxide relayer](/docs/glossary#oxide-relayer) moves the funds
   to your private balance on [the Aztec Network](/docs/glossary#aztec-network).

## Costs and limits

A deposit costs $0.40, shown before sending: $0.25 goes to the Oxide relayer for its Ethereum
network fee, and $0.15 tops up the [fee-paying contract](/docs/glossary#fee-paying-contract). USDC
and USDT deposits also reflect the Maker LitePSM or Curve swap rate to DAI.

Each deposit must be at least $1 and below $5,000, within the shared daily deposit limit. See
[Limits](/docs/limits). Send only USDC, USDT, DAI or ETH to the deposit address, and only on Ethereum.
ETH lands in [Investments](/docs/investments), which has its own deposit fee and limits. Anything
else sent there may not be recoverable.

## How it works

1. Your wallet derives the address. Nothing is requested from a server. The address comes from a
   secret made from your passkey, a salt and your address on the Aztec Network. zk.money calls these
   deposit addresses SIPAs (Segregated Incoming Payment Addresses).
2. The wallet publishes the address on the Aztec Network. You get a private record of it, and
   relayers get a task on Ethereum: deploy the address if needed, then sweep it to the
   [Oxide portal](/docs/glossary#oxide-portal).
3. The address is funded. DAI, USDC, USDT or ETH is sent to the address.
4. A relayer sweeps the address. Any Oxide relayer can run the task. USDC and USDT are swapped to
   DAI, ETH is wrapped as WETH, and the funds enter the Oxide portal for that token.
5. The wallet claims the deposit. The Oxide portal sends a message to the Aztec Network. The wallet
   proves it knows the secret behind the address and claims the funds.

## Troubleshooting failed deposits

- No Oxide relayer picked up the deposit: after 4 minutes, **Activity** offers **Add to balance**.
  Choose **Finish deposit** to submit it from an Ethereum wallet. This sends the funds into the
  private balance and pays the [tip](/docs/glossary#tip) to that wallet. It also publicly links that
  Ethereum wallet to the deposit.
- When gas prices on Ethereum are high, you may wait longer for a deposit to be swept. Relayers
  sweep only when it is profitable for them.
- Amount below the fee or above the cap: **Activity** marks the deposit recoverable and offers
  **Recover**. Choose **Recover to an Ethereum address** to send the funds out. A second payment to
  a previously used deposit address is not lost. zk.money republishes the address so an Oxide
  relayer sweeps it.

Every exit above requires an Ethereum wallet with ETH for gas and works in both the web wallet and
the desktop app. For unresolved issues, select **Report a bug** in **Settings**.
