# Trust

zk.money is non-custodial and private by default. This page states the guarantees in plain terms, then links to the detail.

## The short version

- No zk.money service holds a user's keys or can move a user's money.
- A passkey signs every payment. The signing key stays in the passkey.
- Payments between zk.money users do not appear on a public chain. The public chain shows no balance, amount, sender or recipient.
- Deposits and withdrawals are public on Ethereum, like every Ethereum transaction.
- Aztec Labs publishes the source code for the web wallet, the desktop app, the contracts and the Oxide enclave and relayer under the MIT licence.
- Users can run the wallet on their own computers and choose the infrastructure it uses.

## What backs them

A user's signing key stays in the passkey, and no zk.money or Oxide service holds a copy. The wallet derives a secret key to read the private balance, and zk.money holds no copy of that either. Losing every passkey loses the wallet, because no one can restore it.

The [public repository](https://github.com/aztec-labs-eng/zkmoney-public) holds the web wallet, the desktop app, the contracts, the Oxide enclave and the relayer source. The desktop app serves the wallet from the user's own computer. Its endpoint settings let users choose a different Ethereum RPC, Aztec node or Oxide enclave. Users can also do the relayer's Ethereum steps themselves.

Some services have no local replacement. The account service authorises new tags, and address screening runs through zk.money. These services can stop a new tag or a withdrawal, but they cannot move money.

## What private means

Private by default has limits. A tag links to public addresses on Ethereum. Anyone who knows the tag can read those addresses, but not the private balance or payments. Deposits and withdrawals show addresses, amounts and times on Ethereum. A deposit and a withdrawal of the same size, close together, invite a guess.

## Read the detail

- [Trust model](/docs/trust) explains what each party can and cannot do.
- [Privacy](/docs/privacy) explains who can see what.
- [Exiting zk.money](/docs/exit) sets out the four routes out.
- [Passkeys](/docs/passkeys) covers keys, backup passkeys and recovery.
- [How to run the desktop app](/docs/desktop) and [How to run an enclave](/docs/run-an-enclave) explain how users can run the wallet and an Oxide enclave.
- [Deposit](/docs/deposit) and [Withdraw](/docs/withdraw) cover the public Ethereum steps.