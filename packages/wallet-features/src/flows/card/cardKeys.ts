/**
 * The card keys of an account, derived from the account secret alone, so a new device finds the same Vault
 * (zkmoney-card `packages/chain/src/keys.ts` derives the same values; `cardKeys.test.ts` pins shared vectors).
 *
 * - The Vault and Pocket secrets: their privacy keys go to the Card System, the secrets themselves never do.
 * - The owner secret: proves the user's own Vault actions. It never leaves the wallet.
 * - The card auth key: an Ed25519 key that signs each Card System request.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { sha256 } from "@aztec-labs/foundation/crypto/sha256"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"

const LABEL = {
  vaultSecret: 0x7a6b6d63617264n,
  vaultSalt: 0x7a6b6d73616c74n,
  owner: 0x7a6b6d6f776e72n,
  pocketSecret: 0x7a6b6d706f636bn,
  pocketSalt: 0x7a6b6d70736c74n,
  cardAuth: 0x7a6b6d61757468n,
} as const

export type VaultSecrets = {
  index: number
  vaultSecretKey: Fr
  vaultSalt: Fr
  ownerSecret: Fr
  ownerHash: Fr
  pocketSecretKey: Fr
  pocketSalt: Fr
}

const derive = (secret: Fr, label: bigint, index: number) =>
  poseidon2Hash([secret, new Fr(label), new Fr(index)])

export async function vaultSecretsOf(accountSecret: Fr, index: number): Promise<VaultSecrets> {
  const ownerSecret = await derive(accountSecret, LABEL.owner, index)
  return {
    index,
    vaultSecretKey: await derive(accountSecret, LABEL.vaultSecret, index),
    vaultSalt: await derive(accountSecret, LABEL.vaultSalt, index),
    ownerSecret,
    ownerHash: await poseidon2Hash([ownerSecret]),
    pocketSecretKey: await derive(accountSecret, LABEL.pocketSecret, index),
    pocketSalt: await derive(accountSecret, LABEL.pocketSalt, index),
  }
}

/** The 32-byte Ed25519 seed of the card auth key: sha256 of the derived field. */
export async function cardAuthSeedOf(accountSecret: Fr): Promise<Uint8Array> {
  const field = await derive(accountSecret, LABEL.cardAuth, 0)
  return new Uint8Array(sha256(field.toBuffer()))
}

/** The hash of a provider card ID that the Vault stores: sha256 reduced to a field, then poseidon2. */
export async function cardHashOf(providerCardId: string): Promise<Fr> {
  const digest = sha256(Buffer.from(providerCardId, "utf8"))
  return poseidon2Hash([Fr.fromBufferReduce(digest)])
}
