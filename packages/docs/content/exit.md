# Exiting zk.money

If a service zk.money relies on stops, you can still get your money out. Find the service that
stopped below. [Services and risks](/docs/trust#parties) lists what each service can and cannot do.

## The normal withdrawal

You start the withdrawal and sign it with your passkey. An Oxide enclave co-signs it, and a relayer
sends the last transaction on Ethereum. See [Withdraw](/docs/withdraw).

## If the relayer stops

Send the last Ethereum transaction yourself. zk.money builds it for you, and you send it from your
own Ethereum wallet. See "Troubleshooting failed deposits" on [Deposit](/docs/deposit) and
"Troubleshooting failed withdrawals" on [Withdraw](/docs/withdraw).

## If the website does not load

Use the [desktop app](/docs/desktop). It runs the wallet on your own computer with the same passkey.
It needs Google Chrome.

## If a network provider stops

Open **Settings > Advanced > Endpoints** and enter another Ethereum RPC or Aztec node. See
[Run the desktop app](/docs/desktop).

<span id="own-enclave"></span>

## If no registered Oxide enclave is online

Register your own Oxide enclave. The portal's Oxide enclave registry, a contract on Ethereum,
accepts a registration from anyone. It checks the Oxide enclave's attestation, a proof from AWS
Nitro Enclaves, and accepts only the approved software.

You need:

- An AWS account and a machine type that supports Nitro Enclaves.
- An image built from the approved version, so it measures the same.
- ETH for the registration's network fees. The proof is too large for one transaction, so you send
  it as several.

Send the registration within an hour of starting the Oxide enclave. The registry refuses an
attestation more than an hour old. [Run an enclave](https://oxide.aztec-labs.com/enclave/) in the
Oxide documentation covers every step.

Then, in the desktop app, open **Settings > Advanced > Endpoints** and set **Enclave URL** to the
address of your Oxide enclave's proxy, without `/rpc`. The address must be HTTPS or local, for
example an SSH tunnel to `http://localhost:8080`.

## Address screening and fee sponsorship still apply

You can start a withdrawal only after the address you withdraw to passes [address
screening](/docs/address-screening), and only while [network fees are sponsored](/docs/fees).
