# Overview

zk.money is an open source, non-custodial wallet that is private by default. Users can send and
receive money privately, earn yield in private savings vaults, and split bills with friends
privately.

zk.money is powered by the [Aztec Network](/docs/glossary#aztec-network), and is available as a
browser web wallet and a locally run [desktop app](/docs/desktop-app). An iOS app is in beta on
TestFlight. zk.money's source code is public on [GitHub](https://github.com/aztec-labs-eng/zkmoney).

## Private and non-custodial

Payments inside zk.money are private, including amounts, sender, recipient and balances. Payments
inside zk.money pay no Ethereum network fee.

Deposits into zk.money and withdrawals out of zk.money are public on Ethereum, like every Ethereum
transaction. However, each deposit gets a new deposit address, so the zk.money account that
receives the deposit stays private. Only the first deposit, which claims a user's tag, is linked to
the account in public. A deposit and a withdrawal of the same size, made close together, can still suggest that two
wallets are linked, so users should [maintain privacy hygiene](/docs/privacy-hygiene).
The [Privacy](/docs/privacy) page explains specifically what stays private for end users.

No zk.money service holds a user's keys or can move a user's money. The
[Services and risks](/docs/trust) page lists what each service can and cannot do.
[Oxide](https://oxide.aztec-labs.com/), a second security protocol that guards against flaws in the
Aztec Network's proofs, checks every payment and withdrawal independently. An attacker would need to
break the Aztec Network and compromise an [Oxide enclave](https://oxide.aztec-labs.com/enclave/) to
take user money. Whoever runs an Oxide enclave sees only encrypted data, never balances or payments.

## Things to know

- zk.money runs on passkeys held by a user's device, password manager or security key. zk.money
  holds no copy of a user's passkeys and can never recover an account or sign in on behalf of a
  user. Add a [backup passkey](/docs/passkeys#backup-passkeys).
- Current transaction limits are set at $5,000 per deposit, payment and withdrawal. ETH in
  [Investments](/docs/investments) has its own cap: 3 ETH per deposit and per withdrawal. The caps
  are expected to grow as the system spreads across more operators. See [Limits](/docs/limits).

## Where to go next

- [Deposit](/docs/deposit): add money from Ethereum or another network.
- [Send and receive](/docs/send-and-receive): share a tag, send money or create a paylink.
- [Withdraw](/docs/withdraw): move money to Ethereum or another network.
- [FAQ](/docs/faq): common questions.
- [Desktop app](/docs/desktop-app): run the wallet locally.
