# Send and receive

Payments inside zk.money are private. When you send funds, only you and the recipient know who paid
whom and how much. Ethereum and [the Aztec Network](/docs/glossary#aztec-network) show no sender,
recipient or amount. [Privacy](/docs/privacy) explains what each party can see.

## Send to a tag

Pay anyone on zk.money by their [tag](/docs/glossary#tag), like `alice` or `bob`. Its as easy as
that.

1. Select **Send**.
2. Enter the recipient's tag, the amount and an optional note.
3. Confirm with your passkey.

Your device builds a private proof of the payment (speed depends on device performance). The
recipient sees your tag, the amount and your note. Nobody else does.

Payments are final once settled, so check the recipient before you confirm. Each payment must stay
below $5,000; see [Limits](/docs/limits).

## Send with a link

A [paylink](/docs/glossary#paylink) sends funds to someone who isn't on zk.money yet. Anyone who
holds the link can claim the funds, so treat it like cash and share it only with the person you mean
to pay.

1. Open **Send** and select **Send with a link**.
2. Choose an amount and how long the link stays valid: 1, 7 or 30 days.
3. Confirm with your passkey, then share the link.

The recipient claims the funds into zk.money and creates an account if they need one. Some links
also let them withdraw straight to an Ethereum address for a fee; see
[Faster withdrawals](/docs/withdraw#faster-withdrawals).

If nobody claims the link, you can take the funds back after it expires.

## Receive

Share your tag or your QR code. On a phone, open **Contacts** and select **Show my QR code**.

Someone outside zk.money can also pay your tag from an Ethereum wallet. The
[Oxide resolver](/docs/glossary#oxide-resolver) turns your tag into a fresh
[deposit address](/docs/glossary#deposit-address) for that payment. If the resolver is down, share
an address from **Deposit** instead.

## Request a payment

A [payment request](/docs/glossary#payment-request) asks for an amount without moving any funds.
Open **Receive**, enter the amount and an optional note. Under **Who from?**, choose:

- **A contact**, to send it as an encrypted message.
- **Anyone**, to share it as a link or QR code. Anyone with the link sees your tag, the amount and
  the note.

To split a bill, select **Split this amount with friends**. Open requests appear in **Activity**,
where you can remind people or cancel the request.

## Troubleshooting payments

- **zk.money shows "No one found".** Check the spelling, since a tag must match exactly.
- **An upgrade is in progress.** During a mandatory [upgrade](/docs/upgrades), you can only pay
  people who have upgraded. Until the recipient upgrades, their tag shows "No one found". You also
  need to upgrade before you can send. A paylink made before the upgrade can't be claimed, and its
  funds go back to the sender when they upgrade.
- **The payment fails to prove or send.** Try again. If it keeps failing, report it from
  **Settings** > **Report a bug**.
- **Sponsored payments are unavailable.** zk.money covers network fees while its fee budget lasts.
  Try again later.
