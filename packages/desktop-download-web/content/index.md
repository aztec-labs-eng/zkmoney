# Overview

zk.money is a private payments application. Your money is held as private notes on the Aztec
network, and your device holds the keys.

<!-- NEW: the next paragraph has no equivalent in the source. Every sentence in it is lifted from
another source page (how-it-works, security-and-exit, guides) so the words are original; the
placement is not. Cut it if you want the index as terse as before. -->
No zk.money server holds a key that can move your money. The public chain does not show your
balance. It does not show the amount of a payment inside zk.money. You pay no Ethereum gas. Other
parties can still stop your money, and there are limits on what your money is and how much you can
move.

These pages tell you what the product does, what it cannot do, and what it costs. Read them before
you put money in.

<!-- NEW: this section does not exist in the source. Each line is a source sentence. -->
## Read these first

- If you lose your passkey, you lose the wallet. We hold no copy. There is no escrow. We cannot
  restore your account.
- Keep every deposit, every payment and every withdrawal below 2,500 US dollars.
- Our terms do not permit use of zk.money from the United Kingdom and New York State, among other
  places. See [Limits and availability](/docs/limits).

<!-- NEW: this section does not exist in the source. The source never defines Oxide, Aztec or
zk.money relative to one another. Wording is mine; confirm it. -->
## What the names mean

**zk.money** is the wallet. It runs as a web wallet and as zk.money Desktop. An iOS app is not yet
released. The same passkey gives you the same wallet on a different computer.

**Oxide** is the bridge underneath it: the portal on Ethereum that holds the real DAI, the enclave
that co-signs every token operation, the relayer that moves deposits and finishes withdrawals, and
the resolver that derives a deposit address for a person who pays your name from outside zk.money.

<!-- TODO: state who operates Oxide, and whether "we" on these pages means zk.money, Oxide, or one
company running both. The source uses "we" for both. -->

**Aztec** is the private network that holds your notes and your balance.

<!-- CUT: "The navigation list is the whole set. There is nothing else to read." Reads as hostile.
Restore if you like it. -->
