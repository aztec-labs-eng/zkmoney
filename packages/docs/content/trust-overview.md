# Trust

This page sums up how far you need to trust zk.money. zk.money is non-custodial and private by default, and you can check the code and run the wallet yourself.

## Custody, privacy and open source

- No zk.money service holds a user's keys or can move a user's money. Users control their passkeys, and every transaction from a user's balance needs a signature from that user's passkey.
- For transactions between zk.money users, Ethereum sees no balances, amounts, senders or recipients.
- Deposits and withdrawals are public on Ethereum, like every Ethereum transaction. Deposits come in through [deposit addresses (SIPAs)](/docs/glossary#deposit-address), so a deposit transaction on Ethereum does not show which user the deposit address links to. The deposit that claims a tag is the one exception.
- The web wallet, the desktop app, the contracts, the Oxide enclave and the relayer are open source under the MIT or Apache 2.0 license.
- You can run the desktop app on your own devices and choose your own Ethereum RPC, Aztec node and Oxide enclave.

## Trust scorecard

<div class="trust-scorecard">

| Dimension | zk.money | Details |
| --- | --- | --- |
| User custody of money | Users hold the keys | The signing key never leaves the user's passkey. zk.money cannot add or replace a passkey. |
| User forced exits | Yes, with conditions | You can send the last Ethereum step of a withdrawal yourself, and can run your own Oxide enclave. The wallet still screens the withdrawal address through zk.money and stops if the check fails. |
| Open source | Public and reproducible | ETHBeat rebuilt the desktop app and the approved Oxide enclave image from the public source code. |
| Payment privacy | Private between users | Ethereum shows deposits and withdrawals, but not payments between zk.money users. |
| Account recovery | Backup passkey | A backup passkey also opens the wallet. zk.money holds no copy, so if you lose every passkey, you lose the wallet. |

</div>

## What private means

Ethereum is public, so privacy in zk.money has limits.

- Deposits and withdrawals show the Ethereum address, the amount and the time.
- A tag is public, and so are the addresses behind the tag. Anyone who knows a tag can look up those addresses, but not the balance or activity.
- A deposit and a withdrawal of the same size, made close together, can still suggest that two wallets are linked.

## Read the detail

- [Services and risks](/docs/trust) for what each service can and cannot do.
- [Privacy](/docs/privacy) for who can see what.
- [Exiting zk.money](/docs/exit) for the four routes out.
- [Passkeys](/docs/passkeys) for keys, backup passkeys and recovery.
- [Run the desktop app](/docs/desktop) and [How to run an enclave](/docs/run-an-enclave) for running the wallet and an Oxide enclave.
- [Deposit](/docs/deposit) and [Withdraw](/docs/withdraw) for the public Ethereum steps.
