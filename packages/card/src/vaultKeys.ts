import { Fr, Fq } from "@aztec-labs/foundation/curves/bn254"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { DOMAIN_RECOVERY, DOMAIN_VAULT, DOMAIN_VAULT_SALT } from "./constants.js"
import { fieldToScalar, type PublicPoint } from "./cardAuth.js"
import type { VaultKeysPayload } from "./types.js"

export interface VaultSecrets {
  index: number
  /** The Vault's secret key. Its privacy keys derive from it, as an account's do. */
  secret: Fr
  /** The Vault's deploy salt. */
  salt: Fr
  /** The Vault's keys: they make its address and open its notes. */
  keys: Awaited<ReturnType<typeof deriveKeys>>
  /** The key whose signature lets anyone move the Vault to a new controller. */
  recovery: { secret: Fq; pub: PublicPoint }
}

/**
 * A Vault's secrets from the account secret and an index, so a new device finds every Vault from
 * the account secret alone.
 *
 * - `secret = poseidon2([DOMAIN_VAULT, msk, index])`
 * - `salt = poseidon2([DOMAIN_VAULT_SALT, msk, index])`
 * - `recovery = poseidon2([DOMAIN_RECOVERY, msk, index])` as a Grumpkin key
 */
export async function deriveVaultSecrets(msk: Fr, index: number): Promise<VaultSecrets> {
  const i = new Fr(BigInt(index))
  const secret = await poseidon2Hash([new Fr(DOMAIN_VAULT), msk, i])
  const salt = await poseidon2Hash([new Fr(DOMAIN_VAULT_SALT), msk, i])
  const recoverySecret = fieldToScalar(await poseidon2Hash([new Fr(DOMAIN_RECOVERY), msk, i]))
  const point = await new Schnorr().computePublicKey(recoverySecret)
  return {
    index,
    secret,
    salt,
    keys: await deriveKeys(secret),
    recovery: { secret: recoverySecret, pub: { x: point.x.toString(), y: point.y.toString() } },
  }
}

/**
 * The privacy keys the Card System needs to read the Vault. They open the Vault's notes and tag
 * its messages. They do not sign for the Vault: only the controller moves funds. `mssk` and
 * `fsk` are the two further master keys that a v6 PXE registration asks for.
 */
export function vaultKeysPayload(
  s: VaultSecrets,
): VaultKeysPayload & { mssk: string; fsk: string } {
  return {
    nhk: s.keys.masterNullifierHidingSecretKey.toString(),
    ivsk: s.keys.masterIncomingViewingSecretKey.toString(),
    ovsk: s.keys.masterOutgoingViewingSecretKey.toString(),
    tsk: s.keys.masterTaggingSecretKey.toString(),
    mssk: s.keys.masterMessageSigningSecretKey.toString(),
    fsk: s.keys.masterFallbackSecretKey.toString(),
  }
}
