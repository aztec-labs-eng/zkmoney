# Overview

zk.money is an open-source, non-custodial wallet for sending and receiving crypto privately.

## Private and non-custodial

Payments inside zk.money are private. Amounts, sender, recipient and balances are not public. Payments inside zk.money pay no Ethereum network fee.

Deposits and withdrawals are public on Ethereum, like every Ethereum transaction. A deposit from Ethereum needs ETH for the network fee.

No zk.money service holds a user's keys or can move a user's money. zk.money runs on the [Aztec Network](/docs/glossary#aztec-network), a private Layer 2 on Ethereum. zk.money uses [Oxide](/docs/glossary#oxide) for an independent layer of security, and anyone can run an [Oxide enclave](https://oxide.aztec-labs.com/enclave/).

## Before you start

- Add a [backup passkey](/docs/passkeys#backup-passkeys) so a second passkey can open the same wallet. If you lose every passkey, you lose the wallet. zk.money holds no copy.
- Every deposit, payment and withdrawal must be below $5,000. The cap is per transaction, not on your balance. See [Limits](/docs/limits).
- Each deposit gets a new [deposit address](/docs/glossary#deposit-address). An address you already shared keeps working, but use each address only once so payments into your wallet cannot be linked. See [Deposit](/docs/deposit).

## Where to go next

- [Deposit](/docs/deposit): add money from Ethereum or another network.
- [Receive and send](/docs/receive-and-send): share your tag, send money or create a paylink.
- [Withdraw](/docs/withdraw): move money to Ethereum or another network.
- [Download the desktop app](/docs/download): run the wallet on your own computer.
- [How to run an enclave](/docs/run-an-enclave): run your own Oxide enclave.
