# Exiting zk.money

You can switch network providers or enclaves and finish a withdrawal yourself if a relayer stops. [Services and risks](/docs/trust#parties) says what each of these services can and cannot do. To start a withdrawal, the wallet still needs a registered enclave, [address screening and network fee sponsorship](/docs/limits).

Choose the steps below for the service that's unavailable.

## 1. The normal withdrawal

You start the withdrawal and sign it. An enclave co-signs, and a relayer sends the last transaction
on Ethereum. See [Withdraw](/docs/withdraw).

## 2. If the relayer stops

You send the last Ethereum transaction yourself. zk.money builds it for you. See "Troubleshooting
failed deposits" on [Deposit](/docs/deposit) and "Troubleshooting failed withdrawals" on
[Withdraw](/docs/withdraw).

## 3. If the website won't load

Use zk.money Desktop. It runs the wallet from your own computer, and it uses the same passkey. It
needs Google Chrome. See [Run the desktop app](/docs/desktop).

<span id="own-enclave"></span>

## 4. If no registered enclave is online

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
