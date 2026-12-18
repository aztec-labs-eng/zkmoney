# Privacy

Your balance and payments inside zk.money are private by default. Deposits and withdrawals leave public records. For what each party can do to your funds, see the [trust model](/docs/trust).

## Create an account or sign in

**Your tag is public.** Anyone who knows or guesses it can look up your Ethereum account, Aztec wallet and messaging addresses, but not your balance.

**Registration.** The deposit that registers your tag publicly links the sending address and amount to your account. Ethereum and the account service both record a hash of your tag alongside your account address. The service also records who invited you, if anyone.

**Backup passkey.** When you [add a backup later](/docs/passkeys#backup-new-address), the public record for your tag connects your old and new Aztec addresses.

<span id="deposits"></span>

## Deposit

Ethereum shows the sending address, deposit address, token, amount and time. An ordinary deposit doesn't name your zk.money account.

| Deposit method | Who can connect it to you? |
| --- | --- |
| Deposit address | Anyone you give the address to can see every payment to it. An exchange you send from can also link it to your exchange account. |
| Tag lookup from an external wallet | The resolver and the sender's Ethereum provider can link the deposit address to your tag. The resolver sees the IP address that made the lookup. |
| Another network | The bridge publicly links the sending wallet on that network to your Ethereum deposit address. |
| Manual completion or recovery | Ethereum shows which wallet submitted the transaction and where the money went. |

Use a new [deposit address](/docs/deposit) each time.

## Send and receive inside zk.money

**Send to a tag.** Only the recipient sees your tag, Aztec address and the amount. Nothing else is public.

**Ask a contact.** The contact receives your tag, token, amount and any note or expiry in an encrypted XMTP message.

**Share a request link or QR code.** Anyone with a copy sees your tag and any amount, note or deposit address you included.

**Split a bill.** Anyone with the link sees the names or tags, each person's share, who's marked as paid and any note.

If you include other ways to send money, treat your saved bank details, app handles and wallet addresses as shared with anyone who has the request or split link.

## Share a paylink

**Anyone with the link** can see the amount, claim window and note, and claim the money while the link is open. The secret after `#` stays out of the browser's page request. Forwarding the link shares it.

**When you claim**, the sender sees the link was claimed. Claiming to zk.money doesn't publish a payout address. Claiming to Ethereum lets the sender and other link holders match the public amount and destination to that paylink.

## Withdraw

Your wallet publishes the amount and payout instructions on Aztec for relayers. Ethereum shows the amount, token, destination and time, but not your tag.

A [new address](/docs/withdraw#fresh-address) avoids a link to earlier activity. Someone watching a deposit and withdrawal of similar amounts close together could still connect them.

## Move money between balances

- **Savings.** When you enter, leave or switch vaults, Ethereum shows the vaults, amount and shares bought or sold, not your total balance or tag.
- **Upgrades.** When you [move from v5 to v6](/docs/upgrades), Ethereum shows each batch amount and your tag points to your new Aztec address. If you withdraw instead, the destination is public. Submitting the refund yourself also reveals your Ethereum wallet address.

## What services see

- **Network providers** see your IP address and request times. Your Ethereum provider sees address lookups. Your Aztec node can group requests from one connection and see when you submit a payment.
- **Oxide enclaves** decrypt amounts and wallet addresses to check payments. The server operator sees the timing and size of encrypted requests, not the content.
- **Address screening.** When you connect a wallet to deposit, verify an old account, recover money or withdraw, zk.money sends the address and network to Predicate for [screening](/docs/address-screening). This includes paylink payouts.
- **Usage data.** zk.money counts sign-up and sign-in steps and daily wallet opens without a user ID. If you turn on analytics, usage events can include a device ID, approximate region, timings and amount ranges. The device ID is a random ID your browser creates, not linked to your account or addresses. It stays until you clear the site's data. Paylink reports use a separate ID to count opens and claims for the same link.
- **Error reports.** If you send a report, zk.money receives what you type, including any tag or address you mention, even with analytics off. A report travels under its own ID, not the device ID your usage events carry. It still says when it was sent, which step failed and what kind of device you use. Someone who can read both could use those to match a report to your usage events.
- **Docs.** These pages report views, reading depth and searches without a user ID. zk.money can store the words you search for. Don't paste personal details into search.

See the [Privacy Policy](/privacy-policy) for how zk.money uses this information.
