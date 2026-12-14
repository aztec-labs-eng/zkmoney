# Services and risks

No zk.money or Oxide service holds a user's [signing key](/docs/passkeys#signing-and-secret-keys), so no service can move a user's money. A service can still delay or stop transactions. [Exiting zk.money](/docs/exit) covers the ways out if a service stops.

## What each service can do

| Service | What it can do |
| --- | --- |
| Oxide enclave | Co-signs every send and withdrawal, so both stop while no Oxide enclave runs. Anyone can [register their own Oxide enclave](/docs/run-an-enclave) that runs the approved software. |
| Oxide relayer | Can delay deposits and withdrawals. Users can finish both steps themselves in the web wallet. |
| Fee-paying contract | Pays every network fee inside zk.money. If it runs empty, transactions stop until it is topped up. |
| Aztec node | Carries the wallet's reads and sends. If it stops, users can enter another node in **Endpoints** in Settings. |
| Account service | Can stop new tags, but not existing accounts. |
| Screening service | Can block a withdrawal address. The wallet stops a withdrawal if the check fails. See [Limits](/docs/limits). |
| Contract address list | Tells the wallet which contracts to use. Nothing signs the list, so a bad list could point the wallet at the wrong contracts. |
| Oxide resolver | Gives deposit addresses to people who pay a tag from outside zk.money. Ethereum checks the proof behind each address, and the wallet works out its own addresses without the resolver. |
| Savings vaults | Savings sits in Sky's savings vault or the Steakhouse Prime vault on Morpho. zk.money runs neither, and each has its own risks. See [Savings](/docs/savings). |

## What the contracts allow

- The portal on Ethereum has no owner, no admin functions and no upgrade function. The Oxide enclave software it accepts is fixed when the TEERegistry contract is deployed.
- Taking money out of the portal needs two failures at once: a fault in the Aztec Network's proofs and a compromised Oxide enclave.
- Anyone can freeze the portal once the Aztec Network moves to a new rollup, and nobody can freeze it before then. Money still comes out after a freeze. See [Upgrades](/docs/upgrades).

## If zk.money is attacked

Whoever controls the code repository, the web deployment or the domain could ship a wallet that asks users to sign something harmful. That wallet cannot take the signing key, but the user would sign the transaction. zk.money Desktop runs the wallet from the user's own computer, with any Aztec node, Ethereum RPC or Oxide enclave.

## Losing a passkey

A user who loses every passkey loses the wallet. The keys come only from the first passkey and the [backup passkey](/docs/passkeys#backup-passkeys). zk.money holds no copy and cannot restore an account.

The wallet keeps the secret key in the browser, unencrypted, until the user signs out. Someone who gets it, through a harmful browser extension or a shared computer, can see the balance and Activity and read or send messages as the user. They still cannot move money, which needs the signing key in the passkey. Sign out after using a shared computer.
