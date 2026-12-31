# Trust

zk.money is built so you never have to trust zk.money with your money. Your keys stay with you, the code is public and independently rebuilt, and you can run the wallet, the relayer step and the Oxide enclave yourself.

## You hold your keys

No zk.money service holds your keys or can move your money. Every transaction from your balance needs a signature from your passkey, and zk.money cannot add or replace a passkey. Add a [backup passkey](/docs/passkeys#backup-passkeys) so you have a second way in.

## You can verify the code

The web wallet, the desktop app, the contracts, the Oxide enclave and the relayer are open source under the MIT or Apache 2.0 license. ETHBeat independently rebuilt the desktop app and the approved Oxide enclave image from the public source code.

The portal on Ethereum that holds deposits has no owner, no admin functions and no upgrade function. To take money from it, an attacker would need to break both the Aztec Network and an Oxide enclave.

## You can run it yourself

- Run the wallet on your own computer with the [desktop app](/docs/desktop), and choose your own Ethereum RPC, Aztec node and Oxide enclave.
- If a relayer stops, send the last Ethereum step of a deposit or withdrawal yourself. zk.money builds the transaction for you.
- If no Oxide enclave is online, [run your own](/docs/run-an-enclave). Anyone can register one that runs the approved software.

[Exiting zk.money](/docs/exit) explains each route.

[![ETHBeat's privacy chart and ratings for zk.money](/img/ethbeat-zkmoney-ratings.png)](https://ethbeat.org/privacy/projects/zkmoneyv6)

Source: [ETHBeat's zk.money review](https://ethbeat.org/privacy/projects/zkmoneyv6), 14 December 2026.

## Trust scorecard

<div class="trust-scorecard">

| Dimension | zk.money | Details |
| --- | --- | --- |
| Custody | You hold the keys | Your signing key never leaves your passkey. zk.money cannot add or replace a passkey. |
| Forced exit | Yes | You can finish a withdrawal yourself and run your own Oxide enclave. You can start a withdrawal only after the address you withdraw to passes [address screening](/docs/address-screening). |
| Open source | Public and reproducible | ETHBeat rebuilt the desktop app and the approved Oxide enclave image from the public source code. |
| Payment privacy | Private by default | Payments, amounts and balances are private. Deposits and withdrawals are public on Ethereum. |
| Account recovery | Backup passkey | A backup passkey opens the same wallet. zk.money never holds a copy. |

</div>

## Read the detail

- [Services and risks](/docs/trust) for what each service can and cannot do.
- [Privacy](/docs/privacy) and [Maintaining privacy hygiene](/docs/privacy-hygiene) for who can see what.
- [Exiting zk.money](/docs/exit) for every route out.
- [Run the desktop app](/docs/desktop) and [How to run an enclave](/docs/run-an-enclave) to run zk.money yourself.
