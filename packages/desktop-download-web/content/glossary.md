# Glossary

<!-- NEW PAGE. Entries drawn verbatim from how-it-works.md "The parts" were previously marked
"(source)" in the body text, which rendered on the page. The markers are removed; the entries they
marked are the first six below. The rest are written from source sentences where one existed. -->

**Your passkey.** Your passkey produces your master secret key, and every other key comes from it.
Your notes are read on your own device.

**The Aztec Network.** The private network that holds your notes and your balance.

**The Oxide portal on Ethereum.** Holds the real DAI while the Aztec side holds your private claim
on it.

**An enclave.** A sealed server that co-signs token operations, so the token contract can trust a
statement about notes it cannot read. Anyone can run one.

**The deposit address (SIPA).** A fresh Ethereum address for funds coming in. It shows nothing
about you, and each deposit uses a new one.

**The fee-paying contract.** Pays your network fees, so you never need to hold gas.

**Oxide.** The portal, the enclaves, the relayer and the resolver together. <!-- TODO: confirm. -->

**The Oxide relayer.** Moves a deposit from its arrival address into the network, and finishes a
withdrawal on Ethereum. Both jobs are open to anyone.

**The Oxide resolver.** Derives a deposit address for someone who pays your tag from outside
zk.money.

**zk.money.** The wallet: the web wallet, zk.money Desktop, and an iOS app that is not yet released.

<!-- CHANGED from "Your tag is your X handle." -->
**Tag.** A name you choose. Your tag and your account address are a public pair on Ethereum.

**AccountRegistry.** The contract on Ethereum that holds your Aztec address, your Ethereum account
address, and a public key.

**Note.** A private record of value on the Aztec Network.

**Sweep.** Moving a deposit from its arrival address into the shared pool.

**Paylink.** A web link that carries a payment.

**Payment request.** An ask for an amount. It carries no funds and touches no contract.

**Freeze.** The owner of an Oxide portal can freeze it at any time, and a freeze is permanent. It
stops deposits and stops the network from moving. Balances come back through the refund routes,
each of which needs a proof from your wallet and an enclave signature.

**Predicate.** The service that screens Ethereum addresses against a sanctions policy. The check
runs off the chain.

<!-- CHANGED: the entry said XMTP "tells the other person where to find a payment". That pipeline
was deleted in #1348; transfers carry no XMTP message. See docs/messaging/xmtp.md. -->
**XMTP.** The messaging network zk.money uses for payment requests and for finding a contact. It
does not carry payments: a transfer's tag and memo travel on the Aztec Network, inside the
transaction.

**Pimlico.** Pays the Ethereum gas for a new account.

**Curve.** Where the deposit contract swaps USDC or USDT to DAI.

**The recovery kit.** Would find your deposit addresses again from your key alone. It is not built,
and there is no date.
