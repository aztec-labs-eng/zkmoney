# Privacy

This page describes what the system can and cannot see. For the legal document, see the
[Privacy Policy](/privacy-policy).

What happens inside zk.money is private. What crosses the edge, into and out of Ethereum, is not.
That is true of every Ethereum transaction, and is not particular to zk.money. Nor can anything hide
what you tie together yourself.

## Who can see your funds

**An enclave reads the details of an operation, and can never spend anything.** Your wallet
encrypts each operation to the enclave, which opens it inside the sealed server only to co-sign it.
It reads the amounts, the recipients and the withdrawal details, and it holds a key of yours that
finds your notes, but it never receives a key that can spend your funds. The company running the
machine around the enclave sees only encrypted bytes and their sizes: not your balance, and not
your payments.

**A payment between two zk.money users is not public.** No amount and no name reaches a public
chain.

**A payment link carries nothing to a web server.** Everything a link holds sits after the `#` in
the address, which a browser never sends to a server. An email link names a Google or Apple address,
and the claimer's browser proves that address with a zero-knowledge proof, so the address itself
stays offchain.

**Ethereum is public.** Funds enter from an Ethereum address and leave to an Ethereum address.
Those amounts and addresses are public. The tie between a deposit address and you is not, because
that address comes from a shared secret.

**The tag-to-address link is public.** The AccountRegistry on Ethereum holds your Aztec address,
your Ethereum account address, and a public key. Your tag is stored as a hash, so an address cannot
be turned back into a tag. But anyone who knows or guesses your tag can compute that hash and read
your addresses. Treat your tag as public.

**Your messaging address is public and permanent.** zk.money publishes an XMTP binding on Ethereum
when it creates your account, every time, with no setting to turn it off. You can overwrite the
value, but you cannot erase the history.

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

The account service that signs your tag claim keeps a hash of the name, the account address it was
issued to, a nonce, the signature it issued, and timestamps. It also keeps rate-limit counters keyed
by a hashed client identifier, which expire with their window.

The web wallet is a static site with no server of its own. It sends usage events to zk.money's
analytics only if you turn them on, and the deposit and screening events never carry an address.

An error report is different. You choose to send one, and it goes whether or not analytics is on. A
report can quote your tag or an address in its free text, and it travels under its own identifier,
so it cannot be joined to your usage events.
