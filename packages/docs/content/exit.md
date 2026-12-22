# Exiting zk.money

This page covers how to get your money out if a service zk.money relies on stops. You can finish a
withdrawal yourself if a relayer stops, and switch to another network provider or
[Oxide enclave](/docs/glossary#enclave). [Services and risks](/docs/trust#parties) says what each of
these services can and cannot do. To start a withdrawal, the wallet still needs a registered Oxide
enclave, [address screening](/docs/address-screening) and [network fee sponsorship](/docs/fees).

Find the section below for the service that stopped.

## The normal withdrawal

You start the withdrawal and sign it. An Oxide enclave co-signs, and a relayer sends the last
transaction on Ethereum. See [Withdraw](/docs/withdraw).

## If the relayer stops

You send the last Ethereum transaction yourself. zk.money builds it for you. See "Troubleshooting
failed deposits" on [Deposit](/docs/deposit) and "Troubleshooting failed withdrawals" on
[Withdraw](/docs/withdraw).

## If the website does not load

Use the desktop app. It runs the wallet from your own computer, and it uses the same passkey. It
needs Google Chrome. See [Run the desktop app](/docs/desktop).

<span id="own-enclave"></span>

## If no registered Oxide enclave is online

Register your own Oxide enclave. The portal's Oxide enclave registry, a contract on Ethereum,
accepts a registration from any address. It checks the Oxide enclave's attestation, a proof from AWS
Nitro Enclaves, and accepts only the approved software.

You need an AWS account and a machine type that supports Nitro Enclaves. You must build an image
that measures to the approved version. You must send the registration to Ethereum as a set of
transactions, because the proof check is too large for one transaction, and you pay the network fee
for all of them. The registry refuses an attestation more than one hour old, so send the
registration within an hour of starting the Oxide enclave.

For every step, from building the Oxide enclave image to registering it, see
[Run an enclave](https://oxide.aztec-labs.com/enclave/) in the Oxide documentation.

Then point the desktop app at your own Oxide enclave. On the endpoint settings page, set
**Enclave URL** to the address of the Oxide enclave's proxy, without `/rpc`. The wallet runs on an
HTTPS page, so the address must be HTTPS or a local one, for example an SSH tunnel to
`http://localhost:8080`.
