import { concat, keccak256, toBytes, bytesToHex, type Hex } from "viem"
import { Fr, GrumpkinScalar } from "@aztec-labs/aztec.js/fields"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"

/**
 * The keys of one Card Vault, derived from the account's master secret (MSK). One MSK and one index
 * always give the same keys, so a new device finds the Vault with no Card System database.
 *
 * Each key hashes `keccak256(MSK ‖ utf8(label))` into its group, the way the wallet derives its
 * other keys from the MSK (`front-core` `oxideAccountKeys.ts`), under labels of its own.
 */
export interface CardKeys {
  index: number
  /** The Vault's secret key: its privacy keys and, through them, its address come from it. */
  vaultSecretKey: Fr
  /** The address salt of the Vault. */
  salt: Fr
  /** Signs each Card System API request. Its public key is a Vault constructor value. */
  apiKey: GrumpkinScalar
  apiPk: { x: Fr; y: Fr }
  /** Signs a controller recovery. Its public key is a Vault constructor value. */
  recoveryKey: GrumpkinScalar
  recoveryPk: { x: Fr; y: Fr }
}

export const cardLabel = {
  vault: (index: number) => `zkmoney-card/vault/${index}`,
  salt: (index: number) => `zkmoney-card/vault/${index}/salt`,
  api: (index: number) => `zkmoney-card/vault/${index}/api`,
  recovery: (index: number) => `zkmoney-card/vault/${index}/recovery`,
} as const

function scalarOf(msk: Fr, label: string, modulus: bigint): bigint {
  const secretHex = msk.toString()
  if (!/^0x[0-9a-fA-F]+$/.test(secretHex)) {
    throw new Error("card key derivation: the master secret must stringify as 0x-hex")
  }
  const digest = keccak256(concat([secretHex as Hex, bytesToHex(toBytes(label))]))
  const scalar = BigInt(digest) % modulus
  return scalar === 0n ? 1n : scalar
}

const schnorr = new Schnorr()

async function schnorrKey(msk: Fr, label: string) {
  const key = new GrumpkinScalar(scalarOf(msk, label, GrumpkinScalar.MODULUS))
  const pk = await schnorr.computePublicKey(key)
  return { key, pk: { x: pk.x, y: pk.y } }
}

/** The salt that hides a card's commitment in the Vault. A new device derives the same one. */
export function deriveCardSalt(msk: Fr, index: number, cardId: string): Fr {
  return new Fr(scalarOf(msk, `${cardLabel.vault(index)}/card/${cardId}`, Fr.MODULUS))
}

export async function deriveCardKeys(msk: Fr, index: number): Promise<CardKeys> {
  if (!Number.isInteger(index) || index < 0) throw new Error(`card vault index ${index} is invalid`)
  const [api, recovery] = await Promise.all([
    schnorrKey(msk, cardLabel.api(index)),
    schnorrKey(msk, cardLabel.recovery(index)),
  ])
  return {
    index,
    vaultSecretKey: new Fr(scalarOf(msk, cardLabel.vault(index), Fr.MODULUS)),
    salt: new Fr(scalarOf(msk, cardLabel.salt(index), Fr.MODULUS)),
    apiKey: api.key,
    apiPk: api.pk,
    recoveryKey: recovery.key,
    recoveryPk: recovery.pk,
  }
}
