# Receive and send

Anyone with a zk.money account can pay you with nothing but your tag, and you can ask them for a
payment. Sending works the same way in reverse: pay anyone who holds a tag, or send a link to
someone with no wallet at all.

## How to receive funds

There are two ways to be paid inside zk.money: hand out your tag, or ask for a payment. Someone
outside zk.money pays you by sending a token to a deposit address instead — see
[Deposit](/docs/deposit).

### Give someone your tag

Anyone with a zk.money account can pay you with nothing but your tag.

### Send a payment request

A request asks a person for an amount. It carries no funds and touches no contract. Your Receive
screen offers two kinds. A request link is a link you share anywhere, and anyone can pay it, with or
without a zk.money account. A request goes to a contact over XMTP, the
messaging network zk.money uses for requests, and they answer it with a normal payment, or they
decline it.

**If the name resolver stops.** You can still send that person your raw address from your Receive
screen. It cannot give out a wrong address, because Ethereum checks its proof.

## How to send funds

### To a zk.money tag

**What you need:** a balance, and the zk.money tag of the other person.

1. **Enter the tag and the amount.** You can add a short note.
2. **Confirm with your passkey.** The zk.money system reads the registry on Ethereum to find the
   account behind that tag, the Oxide enclave co-signs, and your device computes a zero-knowledge
   proof of the payment.
3. **The zk.money system submits the payment.** Your tag and your note go with it, so the other
   person can see who paid and what for.

That proof takes about one minute on a normal computer. The funds are theirs as soon as the
transaction lands.

Two things to watch for:

- **Payments are final.** Check the recipient zk.money shows you before you confirm, because
  nothing can reverse a payment once it lands. To pay someone you do not fully trust, send a
  payment link instead: if they never claim it, you get the funds back.
- **Each payment must stay below $2,500.** Read [Limits and availability](/docs/limits)
  for more details.

### To someone who does not have a zk.money wallet

There are two kinds of payment link. An open link pays whoever opens it. An email link pays only
the person who signs in to Google or Apple with the address you name; their browser makes a
zero-knowledge proof of that address, so the address stays offchain.

**What you need:** a balance, the Google or Apple address of the other person for an email link,
and a claim window of 1, 7 or 30 days. The default is 30 days.

1. **Choose the amount, the window, and, for an email link, the address.**
2. **Confirm with your passkey.** The funds move into an escrow on Aztec, and zk.money shows you
   the link once the transaction lands.
3. **Send the link.** The other person opens it and claims. They need a zk.money account to claim,
   so a new person makes one first, and an email link also asks them to sign in with Google or
   Apple. The funds then land in their private balance.

Creating a link and claiming one each need a proof of about one minute. An email claim also
downloads a large proving file the first time, so a slow connection makes it slower.

Two things to watch for:

- **Whoever holds an open link holds the funds.** Treat an open link like cash, and send it over a
  channel you trust.
- **Nothing about the link reaches a web server.** Everything it carries sits after the `#` in the
  address, which a server never receives.

### Refunding a payment link

Until somebody claims a link, you can take the funds back. A link is never both claimed and
refunded: the first of the two to land is the only one that counts. Both kinds of link work the same
way.

**Before the expiry**, cancel the link from your activity list and the funds return to you. The
holder can still claim during that time, and the first transaction to land wins, so zk.money stops
offering the cancel about half a minute before the expiry to leave your refund time to land.

**After the expiry**, reclaim the link from your activity list. Nobody can claim it any more, so
there is nothing to race and no deadline.

The expiry is the claim window you chose — 1, 7 or 30 days, 30 by default — which opens about two
minutes after you create the link. Your refund window opens the moment you create the link and
closes at that same expiry; you cannot set it separately.

zk.money keeps what a refund needs in its activity list, on the browser that holds that list.

## Troubleshooting failed payments

If a payment or a claim does not go through, one of these is usually the cause:

- **The tag does not resolve.** Check the spelling.
- **The enclave or the proof fails.** zk.money shows an error you can report. Try again.
- **Sponsored fees are unavailable.** zk.money pays the network fee on your payments. They stop
  while the contract that funds it is empty, and while the Aztec Network's fee is higher than that
  contract will pay. Try again later.
- **A claimer signs in with a different address than the one you named on an email link.** zk.money
  refuses the claim.
- **The proving file does not load on an email claim.** The claim cannot finish. Try again on a
  better connection.
