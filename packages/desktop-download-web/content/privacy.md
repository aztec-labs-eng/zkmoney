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
[signing key](/docs/passkeys#two-keys).
The company running the machine around the enclave sees only encrypted bytes and their sizes,
never your balance and never your payments.

**A payment between two zk.money users is not public.** No amount and no name reaches a public
chain.

**A payment link carries nothing to a web server.** Everything a link holds sits after the `#` in
the address, which a browser never sends to a server.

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

## <span id="the-private-relay"></span>The private relay

Builds of zk.money that use a private relay show a **Private relay** row in **Settings >
Advanced**. In those builds your wallet sends most of its requests to the Aztec node, the Ethereum
RPC, zk.money's account service, the address screening service and the deposit-address resolver
through a relay run by another company. The relay sees your IP address but cannot read the
requests. zk.money's gateway reads the requests but sees only the relay's address. Every copy of the
same app version uses the same relay and the same gateway key, so the gateway cannot single you out
by them.

The relay does not hide when you are online, how much your wallet sends, or how often. Some
requests still go directly, so whoever answers them sees your IP address:

- some Ethereum reads made for deposits and co-signing, which reach the same Ethereum RPC provider;
- the enclave, and the files the wallet needs for its first proof;
- the app, its configuration, and the list of Oxide deployments it points to;
- the node of an earlier zk.money network, and the public Ethereum RPCs the wallet checks ether.fi
  deposits on;
- the list of earlier users that a past-user tag claim is checked against, from zk.money;
- messaging, Google sign-in for email payment links, swap quotes, and the services you connect
  another wallet through, such as WalletConnect;
- usage events, if you allowed them, which go to zk.money;
- a node or Ethereum RPC you set yourself. The endpoint editor says so.

If the row says **Degraded**, the wallet is using a backup relay that zk.money runs while the usual
relay is down, so zk.money can see your IP address until it switches back.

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

The web wallet is a static site with no server of its own. If you turn analytics on, it sends usage
events to zk.money's analytics: timings, and paylink activity in amount ranges linked to an
anonymized ID, never exact amounts, addresses, or tags. The deposit and screening events never carry
an address. Whatever your answer, it counts signup and login steps and one wallet visit a day, with
no ID.

An error report is different. You choose to send one, and it goes whether or not analytics is on. A
report can quote your tag or an address in its free text, and it travels under its own identifier,
so it cannot be joined to your usage events.
