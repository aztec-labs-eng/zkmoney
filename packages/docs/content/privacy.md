# Privacy

Payments inside zk.money are private. Money that enters or leaves zk.money crosses Ethereum, and every Ethereum transaction is public. See also the [Privacy Policy](/privacy-policy).

## Who can see what

An Oxide enclave can never spend a user's money, and no one outside the Oxide enclave can read the operations inside. The wallet encrypts each operation to the Oxide enclave. The Oxide enclave opens the operation inside a sealed server only to check it and co-sign it, and never receives the user's [signing key](/docs/passkeys#signing-and-secret-keys). The company that runs the machine around the Oxide enclave sees only encrypted bytes and their sizes, never a balance or a payment.

A payment between two zk.money users is not public. No amount and no name reaches a public blockchain.

A paylink sends nothing to a web server. Everything a paylink holds sits after the `#` in the link, and a browser never sends that part to a server.

Money enters zk.money from an address on Ethereum, or on a network the user bridges from. Money leaves to an address on Ethereum, or on a network the user bridges to. Those amounts and addresses are public. The tie between a deposit address and the user is not public, because the deposit address comes from a shared secret. The deposit that claims a user's tag is the exception: that deposit is tied to the user's account address in public.

A user's tag and addresses are linked in public. Two contracts on Ethereum hold the link. The NameRegistry pairs the tag with the user's Ethereum account address. The AccountMetadataRegistry pairs that account with the user's Aztec address and a public key. The NameRegistry stores the tag as a hash, so an address cannot easily be turned back into a tag. But anyone who knows or guesses a tag can compute the hash and read the addresses. Users should treat their tag as public.

A user's messaging address is public and permanent. zk.money writes nothing about XMTP to Ethereum, but the messaging address becomes part of the user's Ethereum account when the account is created. Anyone who looks up the tag can read the messaging address, and the messaging address can never change.

Two services see a little more than Ethereum and the Aztec Network show. The Aztec node the wallet reads from can tell that one account made a set of note requests, which links those requests. When someone outside zk.money pays a user's tag, the resolver sees the sender's network address, the user's tag and address, and the amount. Neither service sees a balance, and neither service can move money.

## How to stay private

- Pick a tag that people do not already link to the user. Anyone who knows a tag can look up the Aztec address behind the tag, but not the balance, the payments or who the user pays.
- Expect deposits and withdrawals to show the address, the amount and the time on Ethereum. A deposit from an exchange account in the user's name tells that exchange that the user added money to zk.money. A withdrawal to an address already tied to the user ties that destination to the user.
- Avoid a deposit and a withdrawal of the same size close together. The match invites a guess, even though no contract links the two.
- Use each deposit address once.

## What zk.money services keep

zk.money's services see operational metadata, such as a deposit-address request, a tag claim or a rate-limit counter. The services never see a balance or what a payment inside zk.money says.

The account service signs tag claims. For each claim, the account service keeps the name's hash, the account address, a nonce, the signature and timestamps. The account service also keeps rate-limit counters, keyed by a hashed client identifier, which expire with their window.

The account service also keeps an invite code for each account, stored beside the messaging address, for the **Invite friends** link on Home. When someone signs up through a user's link, the account service records that the user referred them.

The web wallet is a static site with no server of its own. With analytics on, the web wallet sends usage events to zk.money's analytics: timings, and paylink activity in amount ranges linked to an anonymised ID. The usage events never carry exact amounts, addresses or tags, and the deposit and screening events never carry an address. Whatever the user answers to the analytics prompt, the web wallet counts signup and login steps and one wallet visit a day, with no ID.

The docs site counts page views, reading depth and searches, with no ID. A search's words stay on zk.money's servers.

An error report is different. A user sends one only by choice, whether analytics is on or off. A report can quote the user's tag or an address in its free text. A report travels under its own identifier, so it cannot be joined to the user's usage events.

The wallet sends these Ethereum addresses to Predicate, an outside screening service, through zk.money's servers:

- the address a user withdraws to
- the address a paylink pays out to on Ethereum
- a wallet the user connects to deposit
- the address a registration deposit came from, when the user moves that deposit in from their own Ethereum wallet

Predicate checks each address against a sanctions policy, so Predicate learns that the address was checked.
