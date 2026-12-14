# Vault artifact

Put the compiled Vault contract here as `vault-Vault.json` (the Noir `nargo compile` output of `contracts/vault`). The web wallet's card route loads it on demand with `import.meta.glob`. The file is not part of the card code's bundle until a user opens the Card tab.
