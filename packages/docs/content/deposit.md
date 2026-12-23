# Deposit

Users fund a zk.money private balance by sending USDC, USDT or DAI on Ethereum to a single-use
[deposit address](/docs/glossary#deposit-address). Cross-chain deposits are powered by Across
([https://across.to/](https://across.to/)), and can be accessed by connecting your Ethereum wallet
via the application.

## What users need

- An active [tag](/docs/glossary#tag). The opening deposit claims the tag; see
  [Get started](/docs/get-started).
- USDC, USDT or DAI on Ethereum, or on another supported chain.

## <span id="how-to-deposit"></span>How to deposit

Do not save or reuse a deposit address. A second payment to the same address reduces privacy.

A deposit address accepts USDC, USDT or DAI on Ethereum only. From another supported chain, such as
Base or Arbitrum, choose **Deposit from another chain**. The desktop app does not offer it. Users
claiming a tag cannot choose it either.

1. Open **Deposit** from **Accounts**, **Wallet** or **Payments**.
2. Send the funds in one of these ways:
   - **Show deposit address.** Copy a fresh address and send USDC, USDT or DAI to it on Ethereum.
   - **Connect wallet.** Send USDC, USDT or DAI from a connected Ethereum wallet.
   - **Deposit from another chain.** Connect the wallet that holds the funds and choose the network,
     token and amount. Review the bridging fee, deposit fee and estimated arrival time, then confirm
     the network switch, token approval and transfer. Users can close the sheet while that transfer
     is in flight.
3. Wait up to a few minutes for an [Oxide relayer](/docs/glossary#oxide-relayer) to move the funds
   into the shared pool and for Ethereum's message to settle on
   [the Aztec Network](/docs/glossary#aztec-network).

## Costs and limits

A deposit costs $0.40, shown before sending: $0.25 goes to the Oxide relayer for its Ethereum
network fee, and $0.15 tops up the [fee-paying contract](/docs/glossary#fee-paying-contract). USDC
and USDT deposits also reflect the Maker LitePSM or Curve swap rate to DAI.

Each deposit must be at least $1 and below $5,000, within the shared daily deposit limit. See
[Limits](/docs/limits). Send only USDC, USDT, DAI or ETH to the deposit address, and only on Ethereum.
ETH lands in [Investments](/docs/investments). Anything else sent there may not be recoverable.

## How it works

1. **Your wallet derives the address.** Nothing is requested from a server. You derive a secret from
   your passkey, a salt and your Aztec address (a commitment). The Ethereum address is the CREATE2
   address of the deposit factory for that commitment, a separate commitment for recovery, and this
   deployment's token forwarding table. zk.money calls these deposit addresses SIPAs (Segregated
   Incoming Payment Addresses).
2. **The wallet broadcasts it.** The wallet broadcasts this commitment onto the Aztec Network. This
   delivers a private SIPA event to the user, and broadcasts an L1 operation for the relayers to
   fulfill: deploy the address if there is no code, then sweep to the portal.
3. **The address is funded.** DAI, USDC or USDT is sent to the address.
4. **A relayer sweeps.** Any Oxide relayer can run the published operation. USDC and USDT are
   swapped to DAI and the funds enter the portal.
5. **The wallet claims the deposit.** The portal sends an L1->L2 message. This is the secret
   commitment. The wallet proves knowledge of the ingredients used to make the deposit and claims
   the funds.

## Troubleshooting failed deposits

- No Oxide relayer picked up the deposit: after 4 minutes, **Activity** offers **Add to balance**.
  Choose **Finish deposit** to submit it from an Ethereum wallet. This sends the funds into the
  private balance and pays the [tip](/docs/glossary#tip) to that wallet, though it publicly links
  that Ethereum wallet to the deposit.
- When gas prices on Ethereum are high you may wait longer than expected for a deposit to get swept.
  Relayers only sweep when it is profitable for them to do so.
- Amount below the fee or above the cap: **Activity** marks the deposit recoverable and offers
  **Recover**. Choose **Recover to an Ethereum address** to send the funds out. A second payment to
  a previously used deposit address is not lost; zk.money republishes the address so an Oxide
  relayer sweeps it.

Every exit above requires an Ethereum wallet with ETH for gas and works in both the web wallet and
the desktop app. For unresolved issues, select **Report a bug** in **Settings**.
