# Trust

zk.money is completely non-custodial and private by default. Users can check the code and run the wallet themselves.

## TL;DR

- No zk.money service holds a user's keys or can move a user's money. Users control their passkeys, and every transaction from a user's balance needs a signature from that user's passkey.
- For transactions between zk.money users, Ethereum sees no balances, amounts, senders or recipients.
- Deposits and withdrawals are public on Ethereum, like every Ethereum transaction. Deposits come in through [deposit addresses (SIPAs)](/docs/glossary#deposit-address), so a deposit transaction on Ethereum does not show which user the deposit address links to. The deposit that claims a tag is the one exception.
- The web wallet, the desktop app, the contracts, the Oxide enclave and the relayer are open source under the MIT or Apache 2.0 licence.
- Users can run a locally hosted wallet on their own devices and choose their own Ethereum RPC, Aztec node and Oxide enclave.

[![ETHBeat's privacy chart and ratings for zk.money](/img/ethbeat-zkmoney-ratings.png)](https://ethbeat.org/privacy/projects/zkmoneyv6)

Source: [ETHBeat's zk.money review](https://ethbeat.org/privacy/projects/zkmoneyv6), 14 December 2026.

## Trust scorecard

<div class="trust-scorecard">

| Dimension | zk.money | Details |
| --- | --- | --- |
| User custody of money | Users hold the keys | The signing key never leaves the user's passkey. zk.money cannot add or replace a passkey. |
| User forced exits | Yes, with conditions | Users can send the last Ethereum step of a withdrawal themselves, and can run their own Oxide enclave. The wallet still screens the withdrawal address through zk.money and stops if the check fails. |
| Open-source | Public and reproducible | ETHBeat rebuilt the desktop app and the approved Oxide enclave image from the public source code. |
| Payment privacy | Private between users | Ethereum shows deposits and withdrawals, but not payments between zk.money users. |
| Account recovery | Backup passkey | A backup passkey also opens the wallet. zk.money holds no copy, so a user who loses every passkey loses the wallet. |

</div>

## What private means

There are limits to privacy by default, due to the public nature of Ethereum.

- Deposits and withdrawals show the Ethereum address, the amount and the time.
- A tag is public, and so are the addresses behind the tag. Anyone who knows a tag can look up those addresses, but not the balance or activity.
- A deposit and a withdrawal of the same size, made close together, can still suggest that two wallets are linked.

## Read the detail

- [Services and risks](/docs/trust) for what each service can and cannot do.
- [Privacy](/docs/privacy) for who can see what.
- [Exiting zk.money](/docs/exit) for the four routes out.
- [Passkeys](/docs/passkeys) for keys, backup passkeys and recovery.
- [How to run the desktop app](/docs/desktop) and [How to run an enclave](/docs/run-an-enclave) for running the wallet and an Oxide enclave.
- [Deposit](/docs/deposit) and [Withdraw](/docs/withdraw) for the public Ethereum steps.
