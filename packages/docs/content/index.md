# Overview

zk.money is an open source, non-custodial wallet that is private by default. You can send and
receive money privately, earn yield in private savings vaults, and split bills with friends
privately.

zk.money is powered by the [Aztec Network](/docs/glossary#aztec-network), and is available as a
browser web wallet and a locally run [desktop app](/docs/desktop-app). An iOS app is in beta on
TestFlight.

zk.money's source code is public on [GitHub](https://github.com/aztec-labs-eng/zkmoney).

## Private and non-custodial

Payments inside zk.money are private, including amounts, sender, recipient and balances.

Deposits and withdrawals are public on Ethereum, like every Ethereum transaction. Each deposit gets
a new deposit address, so the account that receives it stays private. To keep deposits and
withdrawals from being linked to you, [maintain privacy hygiene](/docs/privacy-hygiene). The
[Privacy](/docs/privacy) page explains specifically what stays private for you.

No zk.money service holds a user's keys or can move a user's money. The [Services and
risks](/docs/trust) page lists what each service can and cannot do.
[Oxide](https://oxide.aztec-labs.com/), a second security protocol that guards against flaws in the
Aztec Network's proofs, checks every payment and withdrawal independently. An attacker would need to
break both the Aztec Network and compromise an [Oxide
enclave](https://oxide.aztec-labs.com/enclave/) separately to take user funds. Whoever runs an Oxide
enclave sees only encrypted ciphertext, and never sees raw balances or payment details.

## Passkeys and limits

- zk.money runs on passkeys held by your device, password manager or security key. zk.money
  holds no copy of a user's passkeys and can never recover an account or sign in on behalf of a
  user. Users should add a [backup passkey](/docs/passkeys#backup-passkeys).
- The current transaction limit is $5,000 per individual deposit, payment, and withdrawal. See the
  [Limits](/docs/limits) page for more details.

## Where to go next

- [Deposit](/docs/deposit): add money from Ethereum or another network.
- [Send and receive](/docs/send-and-receive): share a tag, send money or create a paylink.
- [Withdraw](/docs/withdraw): move money to Ethereum or another network.
- [FAQ](/docs/faq): common questions.
- [Desktop app](/docs/desktop-app): run the wallet locally.
