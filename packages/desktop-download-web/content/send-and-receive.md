# Receive and send money

<!-- SOURCE: guides.md "Send money" and "Pay someone who has no wallet", verbatim unless marked.
Restructured onto two spines, How to receive money and How to send money, because the page had ten
top-level headings for what are really two tasks. Receive leads: it is the shorter section and the
more inviting one to meet first. "Payment requests" is now a way to receive money
rather than its own section, the paylink flow sits under sending, "What you need" is a bold lead
instead of a heading, and the three troubleshooting lists are merged into one. -->

Anyone with a zk.money account can pay you with nothing but your tag, and you can ask them for a
payment. Sending works the same way in reverse: pay anyone who holds a tag, or send a link to
someone with no wallet at all.

## How to receive money

There are two ways to be paid inside zk.money: hand out your tag, or ask for a payment. Someone
outside zk.money pays you by sending a token to a deposit address instead — see
[Getting funds into zk.money](/docs/deposit).

<!-- TODO: this whole section still needs what the Receive screen actually shows, and what an
incoming payment looks like in your activity list. The source had no receive flow at all; the two
subsections below are written from the send flow and from how-it-works.md "The Oxide resolver". -->

### Give someone your tag

Anyone with a zk.money account can pay you with nothing but your tag. Your wallet finds the payment
on its own, so you do not need to be online when they send, and nothing has to be delivered to you
for the money to be yours.

### Send a payment request

<!-- CHANGED: "the same messaging network" pointed back at the deleted transfer pipeline. Requests
are the thing XMTP does still carry (docs/messaging/xmtp.md: "XMTP carries request and
request-declined lifecycle messages"), so it is named here instead. -->
A request asks a person for an amount. It carries no money and touches no contract. You send it to a
contact over XMTP, the messaging network zk.money uses for requests, and they answer it with a
normal payment, or they decline it.

**If the name resolver stops.** You can still send that person your raw address from your Receive
screen. It cannot give out a wrong address, because Ethereum checks its proof.

## How to send money

### To a zk.money tag

**What you need:** a balance, and the zk.money tag of the other person.

<!-- CHANGED: was five steps that mixed two things you do with three things the system does. Now
three steps on what you do, with the registry lookup, the enclave co-signature and the proof folded
into the step they belong to. -->
<!-- CHANGED, step 3: guides.md said the payment is announced to the other person over a messaging
network, and that their wallet needs that message once to learn where to look. That pipeline was
deleted in #1348 ("chore(xmtp): delete the transfer-DM pipeline"), already merged into next. Per
docs/messaging/xmtp.md: "Transfers carry no XMTP message" — the tag and memo ride in the on-chain
Transfer.meta, and the recipient's TransferEventScanner polls its own private Transfer events. The
page states only what the reader gets from that: the payment arrives on its own. -->
1. **Enter the tag and the amount.** You can add a short note.
2. **Confirm with your passkey.** The zk.money system reads the registry on Ethereum to find the
   account behind that tag, the Oxide enclave co-signs, and your device computes a zero-knowledge
   proof of the payment.
3. **The zk.money system submits the payment.** Your tag and your note go with it, so the other
   person can see who paid and what for.

That proof takes about one minute on a normal computer. The other person does not need to be online:
their wallet picks the payment up on its own, and the money is theirs as soon as the transaction
lands.

<!-- CHANGED: the finality warning is the FAQ's paid-the-wrong-person answer, which had no home on
this page. The cap replaces "each payment must stay below the same cap", which named no figure. -->
Two things to watch for:

- **Payments are final.** Check the recipient zk.money shows you before you confirm, because
  nothing can reverse a payment once it lands. To pay someone you do not fully trust, send a
  payment link instead: if they never claim it, you get the money back.
- **Each payment must stay below 2,500 US dollars.** Read [Limits and availability](/docs/limits)
  for more details.

### To someone who doesn't have a zk.money wallet

A payment link is a web link that carries a payment. There are two kinds. An open link pays whoever
opens it. An email link pays only the person who signs in to Google or Apple with the address you
name; their browser makes a zero-knowledge proof of that address, so the address stays off the
chain.

**What you need:** a balance, the Google or Apple address of the other person for an email link,
and a claim window of 1, 7 or 30 days. The default is 30 days.

<!-- CHANGED: was five steps; steps 2 and 3 merged, since confirming and receiving the link are one
action from the user's side. -->
1. **Choose the amount, the window, and, for an email link, the address.**
2. **Confirm with your passkey.** The money moves into an escrow on Aztec, and zk.money shows you
   the link once the transaction lands.
3. **Send the link.** The other person opens it and claims. They need a zk.money account to claim,
   so a new person makes one first, and an email link also asks them to sign in with Google or
   Apple. The money then lands in their private balance.

Creating a link and claiming one each need a proof of about one minute. An email claim also
downloads a large proving file the first time, so a slow connection makes it slower.

Two things to watch for:

- **Whoever holds an open link holds the money.** Treat an open link like cash, and send it over a
  channel you trust.
- **Nothing about the link reaches a web server.** Everything it carries sits after the `#` in the
  address, which a server never receives.

### Refunding a payment link

Until somebody claims a link, you can take the money back. A link has two windows, and both kinds
of link work the same way.

- **The claim window** is the one you choose: 1, 7 or 30 days, and 30 by default. It opens about two
  minutes after you create the link, and it closes at the expiry you chose.
- **The refund window** is yours. It opens the moment you create the link. zk.money closes it at
  the same expiry as the claim window, and you cannot set it separately.

While both windows are open, cancel the link from your activity list and the money returns to you.
The holder can still claim during that time, and the first transaction to land wins. zk.money stops
offering the cancel about half a minute before the windows close, so that your refund can still land
in time.

After the expiry, reclaim the link from your activity list. Nobody can claim it any more, so there
is nothing to race, and there is no deadline.

A link is never both claimed and refunded. The first of the two to land is the only one that counts.

<!-- NEW: the second sentence is my inference from the first. -->
zk.money keeps what a refund needs in its activity list, on the browser that holds that list. Refund
a link from the browser that made it.

### How to cancel a payment that is stuck

<!-- CHANGED: guides.md said "iPhone app" and "browser wallet"; standardised on "iOS app" and
"web wallet" across every page. -->
<!-- TODO: zk.money Desktop is not covered either way here. It runs the web wallet on your own
computer, so it presumably cannot cancel either, but say so rather than leaving it out. -->
The iOS app, which is not yet released, can cancel a transaction that takes too long. The web
wallet cannot do this today.

Cancel sends a second transaction with the same number as the first, and the network accepts one of
the two only. The first can still land, and the app tells you which one did.

### Troubleshooting failed payments

<!-- MERGED: this list was three separate ones — the send failures, and the two claim failures
under the paylink section. -->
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
