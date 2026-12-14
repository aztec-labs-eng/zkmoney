// Key and hash derivations that the wallet, the Card System and the Vault contract share. Each domain separator
// matches `contracts/vault/src/main.nr` of the zkmoney-card repo, and each function matches
// `packages/vault-client/src/keys.ts` there. The unit tests pin them with fixed vectors.
import { Fr, GrumpkinScalar } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashBytes } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

const ascii = (text: string) => new Fr(BigInt(`0x${Buffer.from(text).toString("hex")}`))

export const OWNER_DOMAIN = ascii("owner")
export const SETTLEMENT_DOMAIN = ascii("settle")
export const WITHDRAW_DOMAIN = ascii("withdraw")
const VAULT_SECRET = ascii("vault")
const VAULT_SALT = ascii("vault-salt")
const VAULT_OWNER = ascii("vault-owner")
const CARD_AUTH = ascii("card-auth")

export type VaultSecrets = {
  /** Gives every key of the Vault address. It never leaves the wallet. */
  secretKey: Fr
  salt: Fr
  /** Authorizes the user's Vault calls. It never leaves the wallet. */
  ownerSecret: Fr
  ownerHash: Fr
}

export function ownerHashOf(ownerSecret: Fr): Promise<Fr> {
  return poseidon2Hash([OWNER_DOMAIN, ownerSecret])
}

/** The secrets of Vault `index` of the account with the account secret `msk`. */
export async function vaultSecretsOf(msk: Fr, index: number): Promise<VaultSecrets> {
  const i = new Fr(index)
  const ownerSecret = await poseidon2Hash([msk, VAULT_OWNER, i])
  return {
    secretKey: await poseidon2Hash([msk, VAULT_SECRET, i]),
    salt: await poseidon2Hash([msk, VAULT_SALT, i]),
    ownerSecret,
    ownerHash: await ownerHashOf(ownerSecret),
  }
}

export type WithdrawGrant = {
  vault: AztecAddress
  amount: bigint
  to: AztecAddress
  nonce: Fr
  expiry: bigint
}

/** The message that the co-signer signs for a fast withdrawal. */
export function withdrawMessageOf(grant: WithdrawGrant): Promise<Fr> {
  return poseidon2Hash([
    WITHDRAW_DOMAIN,
    grant.vault.toField(),
    new Fr(grant.amount),
    grant.to.toField(),
    grant.nonce,
    new Fr(grant.expiry),
  ])
}

export async function publicKeyOf(key: GrumpkinScalar): Promise<{ x: Fr; y: Fr }> {
  const point = await new Schnorr().computePublicKey(key)
  return { x: point.x, y: point.y }
}

/** The card auth key of an account. The server stores only its public key. */
export async function cardAuthKeyOf(msk: Fr, salt: Fr): Promise<GrumpkinScalar> {
  const seed = await poseidon2Hash([msk, CARD_AUTH, salt])
  return GrumpkinScalar.fromBufferReduce(seed.toBuffer())
}

/** The account ID of the Card System: the hash of the card auth public key. */
export function accountIdOf(publicKey: { x: Fr; y: Fr }): Promise<Fr> {
  return poseidon2Hash([publicKey.x, publicKey.y])
}

/** The Vault's record of a card. It binds the card and the account's card auth key to the Vault. */
export async function cardCommitmentOf(card: {
  provider: string
  cardId: string
  accountKeyHash: Fr
  salt: Fr
}): Promise<Fr> {
  const cardIdHash = await poseidon2HashBytes(Buffer.from(card.cardId, "utf8"))
  return poseidon2Hash([ascii(card.provider), cardIdHash, card.accountKeyHash, card.salt])
}
