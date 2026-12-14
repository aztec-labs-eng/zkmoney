# Exiting zk.money

None of the services in [Services and risks](/docs/trust) can take your funds, but each one can stop
being available on its own accord. Your way out of the zk.money system does not depend on any
individual service staying operational, since the published code, the local copy of your wallet in
zk.money Desktop, and the open registries on Ethereum exist.

Below are the four routes out, easiest first. You only need the next one down if the one above it is
unavailable to you.

## 1. The normal withdrawal

You start the withdrawal and sign it. An enclave co-signs, and a relayer sends the last transaction
on Ethereum. See [Withdraw](/docs/withdraw).

## 2. If the relayer stops

You send the last Ethereum transaction yourself. zk.money builds it for you. See "Troubleshooting
failed deposits" on [Deposit](/docs/deposit) and "Troubleshooting failed withdrawals" on
[Withdraw](/docs/withdraw).

## 3. If the zk.money website disappears

Use zk.money Desktop. It runs the wallet from your own computer, and it uses the same passkey. It
needs Google Chrome. See [How to run the desktop app](/docs/desktop).

In zk.money Desktop you can point the wallet at a different Ethereum RPC, a different Aztec node,
and a different enclave, from the wallet's settings or the desktop app's own settings page. It is the local
exit you can use today.

For funds on the previous zk.money version, on Aztec v5, a copy of the old network is stored
permanently on Arweave. You can serve it from your own computer and point zk.money Desktop at it.
See [Funds on the old network](/docs/desktop#old-network). To move those funds to the current version, or to withdraw them, see [Upgrades](/docs/upgrades).

## 4. If every operator stops operating, including every Oxide enclave

You register your own enclave. The portal's enclave registry, a contract on Ethereum, accepts a registration from
any address.

The contract checks a proof from AWS Nitro Enclaves. The proof must show that the software
measurement of your enclave is one the portal already approves. The contract also refuses debug
mode. So you cannot register modified software, and a hostile operator cannot sign an invalid
operation.

You need an AWS account and a machine type that supports Nitro Enclaves. You must build an image
that measures to the approved version. You must send the registration to Ethereum as a set of
transactions, because the proof check is too large for one transaction, and you pay the network fee
for all of them. The registry refuses an attestation more than one hour old, so send the
registration within an hour of starting the enclave.

For every step, from building the enclave image to registering it, see
[Run an enclave](https://oxide.aztec-labs.com/enclave/) in the Oxide documentation.

Then point zk.money Desktop at your own enclave. On the endpoint settings page, set **Enclave URL**
to the address of the enclave's proxy, without `/rpc`. The wallet runs on an HTTPS page, so the
address must be HTTPS or a local one, for example an SSH tunnel to `http://localhost:8080`.
