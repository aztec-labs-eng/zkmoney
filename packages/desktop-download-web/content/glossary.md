# Glossary

<!-- NEW PAGE. Entries marked (source) are verbatim from how-it-works.md "The parts". The rest are
mine, built from source sentences where one existed. -->

**Your device and its passkey.** (source) The passkey makes your master key, and every other key
comes from it. Your notes are read on your own machine.

**The Aztec network.** (source) The private network that holds your notes and your balance.

**The Oxide portal on Ethereum.** (source) It holds the real DAI while the Aztec side holds your
private claim on it.

**The enclave.** (source) The sealed server that co-signs token operations, so the token contract
can trust a statement about notes it cannot read.

**The deposit address (SIPA).** (source) A fresh Ethereum address for money coming in. It shows
nothing about you, and each deposit uses a new one.

**The fee-paying contract.** (source) It pays your network fees, so you never hold gas.

**Oxide.** The portal, the enclave, the relayer and the resolver together. <!-- TODO: confirm. -->

**zk.money.** The wallet: the web wallet, zk.money Desktop, and an iOS app that is not yet released.

**Tag.** A name you choose. <!-- CHANGED from "Your tag is your X handle." --> Your tag and your account
address are a public pair on Ethereum.

**AccountRegistry.** The contract on Ethereum that holds your Aztec address, your Ethereum account
address, and a public key.

**Note.** A private record of value on the Aztec network. <!-- NEW wording. -->

**The Oxide relayer.** It moves a deposit from its arrival address into the network, and finishes a
withdrawal on Ethereum. Both jobs are open to anyone.

**The Oxide resolver.** The resolver derives a deposit address for a person who pays your name from
outside zk.money.

**Sweep.** Moving a deposit from its arrival address into the shared pool. <!-- NEW wording. -->

**Paylink.** A web link that carries a payment.

**Payment request.** A request asks a person for an amount. It carries no money and touches no
contract.

**Predicate.** The service that screens Ethereum addresses against a sanctions policy. The check
runs off the chain.

**XMTP.** The messaging network the wallet uses to tell the other person where to find a payment.
<!-- NEW wording; the source names XMTP only in the "messaging address" paragraph. -->

**Pimlico.** Pays the Ethereum gas for a new account.

**Curve.** Where the deposit contract swaps USDC or USDT to DAI.

**Freeze.** The owner of the Oxide portal can freeze it at any time. A freeze is permanent. It stops
deposits and stops the network from moving. Balances come back through the refund routes, which need
a proof from your wallet and an enclave signature.

**The recovery kit.** Finds your deposit addresses again from your key alone. It is not built. We
give no date.
