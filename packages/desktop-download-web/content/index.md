# Overview

zk.money is an open source, self-custodial wallet that lets people send and receive crypto
privately. Your money is held as private notes on the Aztec Network, and your device holds the
keys.

<!-- NEW: the next two paragraphs are supplied copy, not drawn from the source pages. -->
Because zk.money is non-custodial and powered by immutable smart contracts, any crypto held in
zk.money wallets remains completely in control of the user. No one can spend or move funds in
zk.money, apart from the user themselves. There is no privileged admin role in the system whatsoever
and no zk.money server that holds admin keys to move your money.

<!-- CHANGED: "spend, move, or freeze" narrowed to "spend or move". A freeze is possible — Trust
and exit says the Oxide portal owner can freeze the portal at any time, permanently — but it never
stops withdrawals, so spend/move holds everywhere while "freeze" did not. The freeze is documented
on Trust and exit ("Who can stop your money"); this page no longer mentions it at all. -->

<!-- CHANGED: "You pay no Ethereum gas" is now scoped to payments inside zk.money, because
limits.md, deposit.md and get-started.md all say you pay gas on your own deposit. The caveat says
"a deposit" rather than "your initial deposit": gas is due on every deposit you send from your own
Ethereum wallet, and limits.md lists three self-service jobs that cost gas too. -->
The private Aztec Network does not show your balance, and it does not show the amount or
participants in a transaction inside zk.money. You pay no Ethereum gas on payments inside zk.money,
although sending a deposit from your own Ethereum wallet requires L1 Ethereum gas. Initially, there
are limits on how much crypto can be moved through the system and through a single account.

These docs tell you what zk.money does, what it cannot do, and what it costs.

<!-- NEW: this section does not exist in the source. The third bullet is a source sentence; the
first two are supplied copy. Notes on individual bullets are collected here rather than between
them, because an HTML comment between two list items splits the list into separate <ul>s. -->
<!-- CHANGED, second bullet: supplied copy read "below 2,5000 USD"; set to 2,500, the figure every
page now states. Correct this if the cap is in fact moving. -->
<!-- TODO, third bullet: link "Our terms" to the terms of use. The page does not exist yet, so the
phrase is unlinked; add the href here when it is published. -->
## Important notes to read first

- If you lose your passkey, you lose the wallet. No one holds a copy of your passkeys, and there is
  no escrow. No one can restore your account if the passkey is lost.
- Every deposit, payment, and withdrawal will initially be restricted to be below 2,500 USD.
- Our terms do not permit use of zk.money from the United Kingdom and New York State, among other
  places. See [Limits and availability](/docs/limits).

<!-- NEW: this section does not exist in the source, which never defines Oxide, Aztec or zk.money
relative to one another. The three definitions below are supplied copy. -->
<!-- NAMING: this section is titled "High-level glossary" while /docs/glossary is titled "Glossary".
Two glossaries on one sidebar invites the reader to wonder which one to use. Consider "How the
pieces fit together" here, or folding these three entries into the Glossary page. -->
## High-level glossary

**zk.money** is the wallet. zk.money can be run as a web wallet at the zk.money domain, and as a
self-run desktop app. An iOS app is in progress but is not yet released. The same passkey will give
you access to the same wallet on a different computer.

**Oxide** is a temporary "training wheels" system that intends to protect against cryptographic
vulnerabilities in the underlying Aztec Network proving system. It is built on AWS Nitro Enclaves
and works by having the user simulate the Aztec Network transaction. Oxide serves as the following:
(1) the portal on Ethereum that holds the L1-bridged DAI; (2) the enclave that co-signs every token
operation; (3) the relayer that moves deposits and finishes withdrawals; and (4) the resolver that
derives a deposit address for a person that transacts with your tag from outside of the zk.money
system.

<!-- TODO: still unstated — who operates Oxide, and whether "we" on these pages means zk.money,
Oxide, or one company running both. The source uses "we" for both. -->

**Aztec Network** is the decentralized and private network on which your notes and zk.money balance
ultimately live.

<!-- CUT: "The navigation list is the whole set. There is nothing else to read." Reads as hostile.
Restore if you like it. -->
