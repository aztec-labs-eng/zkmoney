/**
 * A Vault's secret and salt come from the account secret and a counter, so a new device finds each
 * Vault again from the account secret alone (design.md 2.3):
 * `vault_secret = poseidon2([msk, DOMAIN_VAULT_SECRET, index])` and
 * `salt = poseidon2([msk, DOMAIN_VAULT_SALT, index])`.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"

/** ASCII "vault-secret": the domain of a Vault's secret, as `card-contracts` fixes it. */
export const DOMAIN_VAULT_SECRET = 0x7661756c742d736563726574n
/** ASCII "vault-salt": the domain of a Vault's salt. */
export const DOMAIN_VAULT_SALT = 0x7661756c742d73616c74n

export interface VaultSeed {
  index: number
  secret: Fr
  salt: Fr
}

export async function deriveVaultSeed(msk: Fr, index: number): Promise<VaultSeed> {
  const at = new Fr(BigInt(index))
  const [secret, salt] = await Promise.all([
    poseidon2Hash([msk, new Fr(DOMAIN_VAULT_SECRET), at]),
    poseidon2Hash([msk, new Fr(DOMAIN_VAULT_SALT), at]),
  ])
  return { index, secret, salt }
}
