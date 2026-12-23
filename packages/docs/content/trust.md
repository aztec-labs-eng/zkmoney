# Services and risks

No zk.money or Oxide service holds a user's [signing key](/docs/passkeys#signing-and-secret-keys), so no service can move a user's money. A service can still delay or stop transactions. This page lists what each service can do, and [Exiting zk.money](/docs/exit) covers the ways out if one stops.

<span id="parties"></span>

## What each service can do

| Service | What it can do |
| --- | --- |
| Oxide enclave | Co-signs every send and withdrawal, so both stop while no Oxide enclave runs. Anyone can [register their own Oxide enclave](/docs/run-an-enclave) that runs the approved software. |
| Oxide relayer | Can delay deposits and withdrawals. You can finish either one yourself in the wallet. |
| Fee-paying contract | Pays the network fees inside zk.money. If it runs empty, transactions wait until it is topped up, because you cannot pay the fee from your balance. See [Fees](/docs/fees). |
| Aztec node | Reads the Aztec Network and sends your transactions for the wallet. If it stops, enter another node in **Settings > Advanced > Endpoints**. |
| Account service | Can stop new tags, but not existing accounts. |
| Screening service | Can block a withdrawal. The wallet does not start a withdrawal to an address Predicate flags, or while Predicate is down. If the relayer will not finish a withdrawal, you can finish it yourself, because the portal accepts any signed withdrawal. See [Address screening](/docs/address-screening). |
| Contract address list | Tells the wallet which contracts to use. The list is not signed. If someone compromised it, they could give the wallet a deposit address they control, and money sent there would be lost. This applies to deposits, registration fees and Savings deposits. |
| Oxide resolver | Gives deposit addresses to people who pay a tag from outside zk.money. Ethereum checks the proof behind each address. The wallet creates its own addresses without the resolver. |
| Savings vaults | Savings sits in Sky's savings vault or the Steakhouse Prime vault on Morpho. zk.money runs neither, and each has its own risks. See [Savings](/docs/savings). |

## What the contracts allow

- The portal on Ethereum has no owner, no admin functions and no upgrade function. The Oxide enclave software it accepts is fixed when its Oxide enclave registry is deployed.
- Taking money out of the portal would need both a fault in the Aztec Network's proofs and a compromised Oxide enclave.
- Nobody can [freeze](/docs/glossary#freeze) the portal until the Aztec Network moves to a new rollup. After that, anyone can. Money still comes out after a freeze, but you must exit to Ethereum, which needs access to the old Aztec Network data and an Oxide enclave. See [Upgrades](/docs/upgrades) and [Freeze and recovery](https://oxide.aztec-labs.com/portal/freeze).

<span id="attacks"></span>

## If zk.money is attacked

Whoever controls the code repository, the web deployment or the domain could ship a wallet that asks you to sign something harmful. That wallet cannot take the signing key, but if you approve the request, you sign the harmful transaction. The [desktop app](/docs/desktop-app) runs the version you installed, on your own computer, so a later change to the web deployment or the domain does not reach it. You can also point it at your own Aztec node, Ethereum RPC and Oxide enclave.

## Losing a passkey

If you lose every passkey, you lose the wallet. Only your passkeys, the first one and any [backup passkey](/docs/passkeys#backup-passkeys), can open it. zk.money holds no copy and cannot restore an account.

The wallet keeps the secret key in the browser, unencrypted, until you sign out. Someone who gets it, through a harmful browser extension or a shared computer, can see your balance and **Activity**, and read or send messages as you. They still cannot move money, which needs the signing key in the passkey. Sign out after using a shared computer.
