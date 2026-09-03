# Send and receive money

<!-- SOURCE: guides.md "Send money" and "Pay someone who has no wallet", verbatim unless marked. "Pay someone who has no wallet" is folded in as the
last section. -->

You send to a tag, and the payment moves privately on the Aztec network.

## What you need

- A balance.
- The tag of the other person, who must hold one on the same network.

## What happens

1. You enter the tag and the amount. You can add a short note.
2. The wallet reads the registry on Ethereum and finds the account for that tag.
3. The Oxide enclave co-signs. Your device computes the proof, and you confirm with your passkey.
4. The wallet submits the transaction.
5. The wallet sends the other person a message over a messaging network. The message carries your
   tag, your note, and where to find the payment.

The other person does not need to be online when you send. Their wallet needs that message once,
because it is how their wallet learns where to look. Later payments from you arrive without it. The
money is theirs either way, and their wallet checks the network before it shows the payment.

Each payment must stay below the same cap.

**How long it takes** — The proof takes about one minute on a normal computer.

## If it does not work

- The tag does not resolve. Check the spelling.
- The enclave or the proof fails. The wallet shows an error you can report. Try again.
- The fee-paying contract is empty. Payments stop until it is filled again.
- <!-- MOVED from guides.md "What you pay"; it is a reason a payment fails, so it belongs here
  too. --> Sponsorship also stops while the Aztec network fee is above the price the contract will
  pay.

<!-- NEW SECTION. The source has no receive flow. The two sentences below are verbatim from
how-it-works.md "The Oxide resolver". Everything else about receiving needs writing. -->
## Receive money

If the resolver stops, you can still send that person the address from your Receive screen. It
cannot give out a wrong address, because Ethereum checks its proof.

<!-- TODO: what the Receive screen shows; how a zk.money user pays you (your tag); how a person
outside zk.money pays you (deposit address from Receive, or your tag via the resolver); what a
payment from outside looks like in your activity list; what happens if the messaging note never
arrives. -->

## Payment requests

A request asks a person for an amount. It carries no money and touches no contract. You send it to a
contact over the same messaging network, and they answer it with a normal payment, or they decline
it.

## Cancel a payment that is stuck

The iPhone app, which is not yet released, can cancel a transaction that takes too long. The
browser wallet cannot do this today.

<!-- NAMING: guides.md says "iPhone app" and "browser wallet"; security-and-exit.md says "iOS app"
and "web wallet". Pick one pair. Also confirm zk.money Desktop is covered by "the browser wallet". -->

Cancel sends a second transaction with the same number as the first, and the network accepts one of
the two only. The first can still land, and the app tells you which one did.

## Pay someone who has no wallet

A paylink is a web link that carries a payment.

There are two kinds. An open link pays whoever opens it. An email link pays only the person who
signs in to Google or Apple with the address you name. Their browser makes a zero-knowledge proof of that
address, so the address stays off the chain.

Whoever holds an open link holds the money. Treat an open link like cash, and send it over a channel
you trust.

Until somebody claims a link, you can take the money back. See Refunds below.

### What you need

- A balance.
- The Google or Apple address of the other person, for an email link.
- A claim window: 1, 7 or 30 days. The default is 30 days.

### What happens

1. You choose the amount, the window, and, for an email link, the address.
2. You confirm with your passkey. The money moves into an escrow on Aztec.
3. The wallet shows the link after the transaction lands, and you send it.
4. The other person opens it. They need a zk.money account to claim, so a new person makes one
   first. An email link also asks them to sign in with Google or Apple.
5. The money lands in their private balance.

Everything the link carries sits after the `#` in the address, which a web server never receives. No
server sees it.

**How long it takes** — Creating a link and claiming one each need a proof of about one minute. An
email claim also downloads a large proving file the first time, so a slow connection makes it
slower.

### Refunds

A link has two windows, and both kinds of link work the same way.

- **The claim window** is the one you choose: 1, 7 or 30 days, and 30 by default. It opens about two
  minutes after you create the link, and it closes at the expiry you chose.
- **The refund window** is yours. It opens the moment you create the link. The wallet closes it at
  the same expiry as the claim window, and you cannot set it separately.

While both windows are open, cancel the link from your activity list and the money returns to you.
The holder can still claim during that time, and the first transaction to land wins. The wallet
stops offering the cancel about half a minute before the windows close, so that your refund can
still land in time.

After the expiry, reclaim the link from your activity list. Nobody can claim it any more, so there
is nothing to race, and there is no deadline.

A link is never both claimed and refunded. The first of the two to land is the only one that counts.

The wallet keeps what a refund needs in its activity list, on the browser that holds that list.
<!-- NEW: the next sentence is my inference from the one above. --> Refund a link from the browser
that made it.

### If it does not work

- The claimer signs in with a different address than the one you named. The wallet refuses the
  claim.
- The proving file does not load. The claim cannot finish. Try again on a better connection.
