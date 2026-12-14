# Services and risks

No zk.money server or Oxide enclave holds a user's [signing key](/docs/passkeys#signing-and-secret-keys), so no service can move a user's money. A service can still refuse to take part in a transaction. Anyone can finish a deposit or a withdrawal on Ethereum. [Exiting zk.money](/docs/exit) covers what to do when a service stops, and [How it works](https://oxide.aztec-labs.com/guide/how-it-works) in the Oxide documentation covers Oxide itself.

<span id="parties"></span>

## What each service can do

| Service | What it can do |
| --- | --- |
| Oxide enclave | Co-signs every send and withdrawal, to guard against soundness bugs in the Aztec Network. Anyone can register an Oxide enclave, so users can [run their own](/docs/exit#own-enclave) if the others refuse to sign. Running one needs an AWS account. |
| Oxide relayer | Moves deposits into the Aztec Network and finishes withdrawals on Ethereum. Anyone can [run a relayer](https://oxide.aztec-labs.com/relayer/). |
| Fee-paying contract | Pays every network fee inside zk.money. If it runs empty, transactions stop until it is topped up. Users cannot pay the fee from their own balance. |
| Aztec node | Carries the wallet's reads and sends. zk.money hosts one. If it stops, users can enter another node in **Endpoints** in Settings. |
| Account service | Authorises new tags, so it can stop a new account from registering. |
| Address screening | The wallet won't start a withdrawal to an address Predicate flags, or any withdrawal while Predicate is down, and the zk.money relayer won't finish one. Neither check is onchain: the portal accepts a signed withdrawal to any address, and users can finish one themselves. See [Limits](/docs/limits). |
| Contract address list | Tells the wallet which contracts to use, and nothing signs the list. A compromised list can give the wallet a deposit address someone else controls, and money sent there is lost. The same risk applies to tag payments and Savings deposits. |
| Oxide resolver | Gives a deposit address for a tag to people who pay from outside zk.money. Ethereum checks the proof behind every address, so the resolver cannot return a wrong one. |
| Savings vaults | Savings sits in Sky's savings vault or the Steakhouse Prime vault on Morpho. zk.money runs neither, and each vault's own rules and risks apply. See [Savings](/docs/savings). |

## What the contracts allow

- The portal on Ethereum has no owner, no admin functions and no upgrade function. No function lets anyone take money out of it. The Oxide enclave software it accepts is fixed when the TEERegistry contract is deployed.
- Anyone can freeze the portal when the Aztec Network upgrades. Users then have to exit to Ethereum, which needs the old Aztec Network data and an Oxide enclave. See [Freeze and recovery](https://oxide.aztec-labs.com/portal/freeze) in the Oxide documentation.

<span id="attacks"></span>

## If zk.money is attacked

- Draining the portal needs two failures at once: a soundness fault in the Aztec Network and a compromised Oxide enclave.
- Whoever controls the code repository, the web deployment or the domain could ship a version that asks users to sign a malicious transaction. The [desktop app](/docs/desktop-app) runs the version the user installed, so a later change to the web deployment or the domain does not reach it.
