# Privacy

Your balance and payments inside zk.money are private by default. Only deposits and withdrawals leave public records, on Ethereum. This page lists what each step shows, and to whom. To keep those records from pointing to you, see [Maintaining privacy hygiene](/docs/privacy-hygiene).

## Your tag

Your tag is public so people can pay and message you, but it shows nothing about what you do in zk.money. It points to the addresses zk.money registered for you, and those addresses do not show your balance or payments.

The deposit that registers your tag publicly links the sending address and amount to your account. Ethereum and the account service both record a hash of your tag alongside your account address. The service also records who invited you, if anyone.

When you [add a backup passkey later](/docs/passkeys#backup-new-address), the public record for your tag connects your old and new Aztec Network addresses.

<span id="deposits"></span>

## Deposit

Ethereum shows the sending address, deposit address, token, amount and time. A deposit does not name your zk.money account.

| Deposit method | Who can connect it to you? |
| --- | --- |
| Deposit address | Anyone you give the address to can see every payment to it. An exchange you send from can also link it to your exchange account. |
| Tag lookup from an external wallet | The resolver and the sender's Ethereum provider can link the deposit address to your tag. The resolver sees the IP address that made the lookup. |
| Another network | The bridge publicly links the sending wallet on that network to your Ethereum deposit address. |
| Manual completion or recovery | Ethereum shows which wallet submitted the transaction and where the money went. |

Use a new [deposit address](/docs/glossary#deposit-address) each time.

## Send and receive inside zk.money

When you send to a tag, only the recipient sees the amount, your tag and your Aztec Network address. Nothing else is public.

When you request money from a contact, they receive your tag, token, amount and any note or expiry in an encrypted XMTP message.

When you share a request link or QR code, anyone with a copy sees your tag and any amount, note or deposit address you included.

When you split a bill, anyone with the link sees the names or tags, each person's share, who is marked as paid and any note.

If you add other ways to pay you, such as bank details, app handles or wallet addresses, anyone with the request or split link can see them.

## Share a paylink

Anyone with the link can see the amount, claim window and note, and can claim the money while the link is open. The secret part of the link, after `#`, is not sent to the server when the page loads. Anyone you forward the link to can claim it too.

When you claim, the sender sees the link was claimed. Claiming into zk.money does not publish a payout address. Claiming to Ethereum lets the sender and other link holders match the public amount and destination to that paylink.

## Withdraw

Your wallet publishes the amount and payout instructions on the Aztec Network so a relayer can finish the withdrawal. Ethereum shows the amount, token, destination and time, but not your tag.

Withdrawing to a [new address](/docs/withdraw#fresh-address) keeps it from being linked to your earlier activity. A deposit and a withdrawal of similar amounts close together can still be connected. See [Maintaining privacy hygiene](/docs/privacy-hygiene).

## Move money between balances

- **Savings.** When you move funds into, out of or between vaults, Ethereum shows the vault, the amount and the shares bought or sold, but not your tag or total balance.
- **Upgrades.** When you [move from v5 to v6](/docs/upgrades), Ethereum shows each batch amount and your tag points to your new Aztec Network address. If you withdraw instead, the destination is public. If you submit the refund yourself, your Ethereum wallet address is public too.

## What services see

- **Network providers** see your IP address and request times. Your Ethereum provider sees address lookups. Your Aztec node can group requests from one connection and see when you submit a payment.
- **Oxide enclaves** decrypt amounts and wallet addresses to check payments. Whoever runs the Oxide enclave sees only the timing and size of encrypted requests, never their content.
- **Address screening.** When you connect a wallet to deposit, verify an old account, recover money or withdraw, the wallet sends the address and network to Predicate for [screening](/docs/address-screening). The relayer checks withdrawal addresses with Predicate again. Paylink payouts are screened too.
- **Usage data.** zk.money counts sign-up and sign-in steps and daily wallet opens without a user ID. If you turn on analytics, usage events can include a device ID, approximate region, timings and amount ranges. The device ID is a random ID your browser creates, not linked to your account or addresses. It stays until you clear the site's data. Paylink reports use a separate ID to count opens and claims for the same link.
- **Error reports.** If you send a report, zk.money receives what you type, including any tag or address you mention, even with analytics off. A report travels under its own ID, not the device ID your usage events carry. It still says when it was sent, which step failed and what kind of device you use. Someone who can read both could use those to match a report to your usage events.
- **Docs.** These pages report views, reading depth and searches without a user ID. zk.money can store the words you search for. Do not paste personal details into search.

See the [Privacy Policy](/privacy-policy) for how zk.money uses this information.
