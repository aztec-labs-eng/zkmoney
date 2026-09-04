# Overview

zk.money is an open source, self-custodial wallet that lets people send and receive crypto
privately.

Because zk.money is non-custodial and powered by immutable smart contracts, any crypto held in
zk.money wallets remains completely under the user's control. No one can spend or move funds in
zk.money, apart from the user themselves. There is no privileged admin role in the system and there
is no centralized zk.money server whatsoever with admin keys to move funds.

The private Aztec Network does not show your balance, and it does not show the amount or
participants in a transaction inside zk.money. You pay no Ethereum gas on payments inside zk.money,
although sending a deposit from your own Ethereum wallet requires L1 Ethereum gas. Initially, there
are limits on how much crypto can be moved through the system and through a single account.

## Important notes

<!-- TODO, third bullet: link "The terms of use" once the page is published. -->
- If you lose your passkey, you lose the wallet. No one holds a copy of your passkeys, and there is
  no escrow. No one can restore your account if the passkey is lost.
- Every deposit, payment, and withdrawal will initially be restricted to be below $2,500.
- The terms of use do not permit use of zk.money from the United Kingdom and New York State, among
  other places. See [Limits and availability](/docs/limits).

## High-level glossary

**zk.money** is the wallet. zk.money can be run as a web wallet at the zk.money domain, and as a
self-run desktop app. The same passkey will give you access to the same wallet on a different
device.

**Oxide** is a protocol that runs "alongside" the Aztec Network, which provides an independent layer
of security against vulnerabilities in the Aztec Network's proving system. It is built on AWS Nitro
Enclaves and works by having the user simulate the Aztec Network transaction.

The Oxide protocol consists of the following: (1) a portal on Ethereum that holds L1-bridged DAI;
(2) an enclave that co-signs every token operation, such as a transfer within Aztec or a withdrawal
to Ethereum; (3) a relayer that moves deposits and finishes withdrawals; and (4) a resolver that
derives a deposit address for a person that transacts with your tag from outside of the zk.money
system.

Oxide is a separate protocol from zk.money, and every role in it is permissionless. zk.money runs
the default enclave, relayer and resolver, and anyone, including you, can run their own and point
the wallet at it.

**Aztec Network** is the decentralized and private network on which your notes and zk.money balance
ultimately live.

