# @obsidion/card

The wallet's client for the zk.money Card System. It sits above `@obsidion/sdk` and below `@obsidion/wallet-features`.

- `cardAuth`: the card auth key from the account secret (MSK), and the signed request headers.
- `cardClient`: the card-api over HTTP (`impl-notes/api.md` §6).
- `fields`: card key and transaction key hashing, and cents to base units.
- `vaultKeys`: each Vault's secret, salt and recovery key from the MSK and an index.
- `vaultClient`: deploys a Vault, registers its keys in the PXE, finds Vaults on a new device, and builds the controller calls. A `VaultTxRunner` from the wallet sends them.
- `reveal`: the ephemeral key that decrypts the card details on the device.

The compiled Vault contract is not committed. Put it in `artifacts/vault-Vault.json`. The web wallet loads it on demand.
