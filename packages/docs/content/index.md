# Overview

zk.money is the name of the web wallet and desktop app. zk.money is fully non-custodial, open
source and private by default. Users can send and receive money privately, earn yield in private
savings vaults, and split bills with friends privately.

zk.money is powered by the [Aztec Network](/docs/glossary#aztec-network). The wallet can run locally
as a [desktop app](/docs/desktop-app), and the wallet's source code is public on
[GitHub](https://github.com/aztec-labs-eng/zkmoney).

## Private and non-custodial

Payments inside zk.money are private, including amounts, sender, recipient and balances. Payments
inside zk.money pay no Ethereum network fee.

Deposits into zk.money and withdrawals out of zk.money are public on Ethereum, like every Ethereum
transaction. However, each deposit gets a new deposit address, so the zk.money account that
receives the deposit stays private. Only the first deposit, which claims a user's tag, is linked to
the account in public. A deposit and a withdrawal of the same size, made close together, can still suggest that two
wallets are linked, so users should [maintain privacy hygiene](/docs/privacy-hygiene).
[Privacy](/docs/privacy) explains what stays private.

No zk.money service holds a user's keys or can move a user's money. [Services and risks](/docs/trust)
lists what each service can and cannot do.
[Oxide](https://oxide.aztec-labs.com/), a second security protocol that guards against flaws in the
Aztec Network's proofs, checks every payment and withdrawal independently. An attacker would need to
break the Aztec Network and compromise an [Oxide enclave](https://oxide.aztec-labs.com/enclave/) to
take user money. Whoever runs an Oxide enclave sees only encrypted data, never balances or payments.

## Things to know

- zk.money runs on passkeys held by a user's device, password manager or security key. zk.money
  holds no copy and can never sign in for a user. Add a
  [backup passkey](/docs/passkeys#backup-passkeys).
- Current transaction limits are set at $5,000 per deposit, payment and withdrawal. ETH in
  [Investments](/docs/investments) has its own cap: 3 ETH per deposit and per withdrawal. The caps
  are expected to grow as the system spreads across more operators. See [Limits](/docs/limits).

## Where to go next

- [Deposit](/docs/deposit): add money from Ethereum or another network.
- [Send and receive](/docs/send-and-receive): share a tag, send money or create a paylink.
- [Withdraw](/docs/withdraw): move money to Ethereum or another network.
- [FAQ](/docs/faq): common questions.
- [Desktop app](/docs/desktop-app): run the wallet locally.
