// Key derivations that the wallet and the Card System share. Each label and each hash matches
// `packages/chain/src/keys.ts` and `contracts/vault/src/main.nr` of the zkmoney-card repo (branch c5-coord).
// The unit tests pin them with fixed vectors.
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { ed25519 } from "@noble/curves/ed25519"

// Domain labels of the values that the wallet derives from the account secret for Vault `index`.
const LABEL = {
  vaultSecret: 0x7a6b6d63617264n, // "zkmcard"
  vaultSalt: 0x7a6b6d73616c74n, // "zkmsalt"
  owner: 0x7a6b6d6f776e72n, // "zkmownr"
  pocketSecret: 0x7a6b6d706f636bn, // "zkmpock"
  pocketSalt: 0x7a6b6d70736c74n, // "zkmpslt"
  cardAuth: 0x7a6b6d61757468n, // "zkmauth"
}

export type VaultSecrets = {
  index: number
  /** Gives every key of the Vault address. Only its privacy keys leave the wallet. */
  secretKey: Fr
  salt: Fr
  /** Authorizes the user's Vault calls. It never leaves the wallet. */
  ownerSecret: Fr
  ownerHash: Fr
  pocketSecretKey: Fr
  pocketSalt: Fr
}

const derive = (secret: Fr, label: bigint, index: number) =>
  poseidon2Hash([secret, new Fr(label), new Fr(index)])

/** The secrets of Vault `index`, with its Credit Pocket, of the account with the account secret `msk`. */
export async function vaultSecretsOf(msk: Fr, index: number): Promise<VaultSecrets> {
  const ownerSecret = await derive(msk, LABEL.owner, index)
  return {
    index,
    secretKey: await derive(msk, LABEL.vaultSecret, index),
    salt: await derive(msk, LABEL.vaultSalt, index),
    ownerSecret,
    ownerHash: await poseidon2Hash([ownerSecret]),
    pocketSecretKey: await derive(msk, LABEL.pocketSecret, index),
    pocketSalt: await derive(msk, LABEL.pocketSalt, index),
  }
}

/** The Ed25519 secret that signs each Card System request: the SHA-256 of the derived field, as the e2e driver does. */
export async function cardAuthSecretOf(msk: Fr): Promise<Uint8Array> {
  const field = await derive(msk, LABEL.cardAuth, 0)
  return new Uint8Array(await crypto.subtle.digest("SHA-256", field.toBuffer()))
}

export const cardAuthPublicKeyOf = (secret: Uint8Array): string =>
  Buffer.from(ed25519.getPublicKey(secret)).toString("hex")

/** The hash of a provider card ID that the Vault stores: SHA-256 of the ID, reduced to a field, then Poseidon2. */
export async function cardHashOf(providerCardId: string): Promise<Fr> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(providerCardId)),
  )
  return poseidon2Hash([Fr.fromBufferReduce(Buffer.from(digest))])
}
