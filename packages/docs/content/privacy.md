# Privacy

This page describes the privacy model for zk.money. For more information, see the
[Privacy Policy](/privacy-policy).

In general, what happens inside zk.money is private. Whatever crosses the edge of the system, into
and out of Ethereum, is not private. Every Ethereum transaction works that way; it is not
particular to zk.money.

## Who can see your funds

**An enclave can never spend your funds, and nobody can read what it sees.** Your wallet encrypts
each operation to the enclave, and the enclave opens it inside a sealed server only to co-sign it.
Co-signing is what it checks the operation for; it never receives your
[signing key](/docs/passkeys#signing-and-secret-keys).
The company running the machine around the enclave sees only encrypted bytes and their sizes,
never your balance and never your payments.

**A payment between two zk.money users is not public.** No amount and no name reaches a public
chain.

**A payment link carries nothing to a web server.** Everything a link holds sits after the `#` in
the address, which a browser never sends to a server.

**Ethereum is public.** Funds enter from an address on Ethereum, or on a network
you bridge from, and leave to an address on Ethereum, or on a network you bridge to. Those amounts
and addresses are public. The tie between a deposit address and you is not, because that address
comes from a shared secret. The deposit that claims your tag is different: it is tied to your
account address in public.

**The tag-to-address link is public.** Two contracts on Ethereum hold it. The NameRegistry pairs
your tag with your Ethereum account address, and the AccountMetadataRegistry pairs that account
with your Aztec address and a public key. Your tag is stored as a hash, so an address cannot easily be
turned back into a tag. But anyone who knows or guesses your tag can compute that hash and read
your addresses. Treat your tag as public.

**Your messaging address is public and permanent.** zk.money writes nothing about XMTP to Ethereum,
but your messaging address is fixed into your Ethereum account when the account is created. Anyone
who looks up your tag can read it, and it can never change.

**Two services see slightly more than the chain does.** The Aztec node your wallet reads from can
tell that one account is behind a set of note requests, which links those requests to each other.
When someone outside zk.money pays your tag, the resolver sees that sender's network address, your
tag and address, and the amount. Neither one sees your balance, and neither can move anything.

## What you can do about it

- **Your tag is public, and so is the address behind it.** Anyone who knows your tag can look up
  your Aztec address. They cannot see your balance, your payments, or who you pay. But if you pick a
  tag people already associate with you, they can tell the account is yours.
- **Deposits and withdrawals are visible on Ethereum**, like any other Ethereum transaction: the
  address, the amount and the time. If you deposit from an exchange account in your name, that
  exchange knows you funded zk.money. If you withdraw to an address already tied to you, the
  destination is tied to you.
- **A deposit and a withdrawal of the same size, close together, invite a guess**, even though no
  contract links the two.
- **Do not use a deposit address twice.**

## What zk.money services keep

zk.money's services see operational metadata — a deposit-address request, a tag claim, a
rate-limit counter — and never your balance or what a payment inside zk.money says.

The account service that signs your tag claim keeps a hash of the name, the account address it was
issued to, a nonce, the signature it issued, and timestamps. It also keeps rate-limit counters keyed
by a hashed client identifier, which expire with their window.

It also keeps an invite code for your account, stored beside your messaging address, for the
**Invite friends** link on Home. If someone signs up using your link, it records that
 they were referred by you.

The web wallet is a static site with no server of its own. If you turn analytics on, it sends usage
events to zk.money's analytics: timings, and paylink activity in amount ranges linked to an
anonymized ID, never exact amounts, addresses, or tags. The deposit and screening events never carry
an address. Whatever your answer, it counts signup and login steps and one wallet visit a day, with
no ID.

These docs count page views, reading depth and searches, with no ID. A search's words stay on zk.money's servers.

An error report is different. You choose to send one, and it goes whether or not analytics is on. A report can quote your tag or an address in its free text. It travels under its own identifier, not the one your usage events carry. It still says when it was sent, which step failed and what kind of device you use. Someone who can read both could use those to match a report to your usage events.

The wallet sends some Ethereum addresses to Predicate, an outside screening service, through
zk.money's servers: the address you withdraw to, the address a paylink pays out to on Ethereum, a
wallet you connect to deposit, and the address a registration deposit came from when you sweep it
yourself. Predicate checks each address against a sanctions policy, so it learns that the address
was checked.
