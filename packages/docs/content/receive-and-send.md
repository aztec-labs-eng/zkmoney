# Receive and send

Payments inside zk.money are private. Balances, amounts and participants are not public on Ethereum. Users receive funds with a [tag](/docs/glossary#tag), a payment request or a [deposit address](/docs/glossary#deposit-address), and send funds to another tag or through a [paylink](/docs/glossary#paylink).

## Receive with a tag or QR code

Anyone with a zk.money account can pay a tag instead of a `0x` address. External Ethereum wallets can pay a tag through the [Oxide resolver](/docs/glossary#oxide-resolver), which derives a deposit address. If the Oxide resolver is down, share a fresh address from **Deposit** instead; payments inside zk.money continue normally.

On a phone, open **Contacts** and select **Scan QR code** to scan a code or paste a link or tag, or select **Show my QR code** to show the user's own code.

## Request a payment

A [payment request](/docs/glossary#payment-request) asks for an amount without moving funds.

1. Open **Receive** from **Accounts**, **Wallet**, **Payments** or the QR icon in the top bar.
2. Enter an amount and optional note, or select **Split this amount with friends**.
3. Choose **A contact** to send the request over [XMTP](/docs/glossary#xmtp), or **Anyone** to create a shareable link and QR code.
4. Select **Copy link**, **Share** or **Full screen**.

**Save** and **Print** create a permanent card for the user's tag (such as `bob.zk.money`). Open requests appear in **Requests** (under **Wallet**) and **Activity**, with **Remind** and **Cancel** actions. Manage incoming non-contact requests in [Settings](/docs/settings).

## Send to a zk.money tag

Payments are final once settled. Check the recipient before confirming. Each payment must stay below $5,000; see [Limits](/docs/limits).

1. Select **Send** from **Accounts**, **Wallet** or **Payments**.
2. Enter the recipient's tag, the amount and an optional note.
3. Confirm with the passkey.

The device generates a proof in about one minute and submits the payment on [the Aztec Network](/docs/glossary#aztec-network). The recipient sees the sender's tag and note, and receives the funds once settled.

## Send a paylink

Anyone holding a paylink can claim its funds. Treat a paylink like cash and share it over a trusted channel.

1. Open **Send** and select **Send with a link** (or open **Payments** and select **Create paylink**).
2. Choose an amount and a claim window of 1, 7 or 30 days (30 days by default).
3. Confirm with the passkey to lock the funds in escrow on the Aztec Network.
4. Share the link once the transaction settles.

Creating or claiming a paylink takes about one minute to prove. When a paylink uses a sponsored payment, the recipient can claim into zk.money or withdraw directly to an Ethereum address for a fee; see [Faster withdrawals](/docs/withdraw#faster-withdrawals). Otherwise the recipient signs in or creates a zk.money account to claim.

## Refund an unclaimed paylink

Users can reclaim an unclaimed paylink from **Wallet** > **Paylinks** or **Activity**. Cancelling before expiry returns funds immediately, except during the final 30 seconds before expiry so a refund cannot race a claim. After expiry, nobody can claim the link and the sender can reclaim it at any time from any browser.

## Troubleshooting failed payments

- Tag does not resolve: check the spelling.
- [Oxide enclave](/docs/glossary#enclave) or proof error: retry, or report it from **Settings** > **Report a bug**.
- Sponsored payments unavailable: zk.money covers fees while the fee-paying contract has funds and the Aztec Network fee is within its limit. Retry later.
