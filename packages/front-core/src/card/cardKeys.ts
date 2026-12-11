// The Card System's keys and hashes. A Vault's keys derive from the account secret (MSK) and an index, so a
// new device with the MSK finds every Vault. The hashes must equal the Card System's `core/record.ts` and the
// Vault's `messages.nr`.
import {
  poseidon2Hash,
  poseidon2HashBytes,
  poseidon2HashWithSeparator,
} from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import { sha256 } from "@aztec-labs/foundation/crypto/sha256"

/** Domain of the Vault secret: `poseidon2(H(domain), msk, index)`, where `H` hashes the UTF-8 bytes. */
export const VAULT_DOMAIN = "zkmoney-card/vault"
/** Domain of the recovery key: the Grumpkin Schnorr secret `poseidon2(H(domain), msk, index)`. */
export const VAULT_RECOVERY_DOMAIN = "zkmoney-card/vault-recovery"

const COSIGN_SEPARATOR = 0x7a6d6301 // "zmc" 1
const RECOVERY_SEPARATOR = 0x7a6d7601 // "zmv" 1

async function derive(domain: string, msk: bigint, index: number): Promise<bigint> {
  const tag = await poseidon2HashBytes(Buffer.from(domain))
  return (await poseidon2Hash([tag, new Fr(msk), new Fr(BigInt(index))])).toBigInt()
}

export interface VaultSecrets {
  index: number
  /** The Vault secret, the base of the Vault's keys, as a 0x field hex. */
  secret: string
  /** The Grumpkin secret of the recovery key. */
  recoverySecret: bigint
  /** The recovery public key, stored in the Vault at deploy. */
  recoveryKey: { x: bigint; y: bigint }
}

export async function deriveVaultSecrets(msk: bigint, index: number): Promise<VaultSecrets> {
  const secret = await derive(VAULT_DOMAIN, msk, index)
  const recoverySecret = await derive(VAULT_RECOVERY_DOMAIN, msk, index)
  const publicKey = await new Schnorr().computePublicKey(new GrumpkinScalar(recoverySecret))
  return {
    index,
    secret: `0x${secret.toString(16)}`,
    recoverySecret,
    recoveryKey: publicKey.toBigInts(),
  }
}

/** The card hash of a provider card: what the Vault stores for `add_card`. */
export async function cardHashOf(provider: string, providerCardId: string): Promise<bigint> {
  return (await poseidon2HashBytes(Buffer.from(`card:${provider}:${providerCardId}`))).toBigInt()
}

/**
 * The address of a Vault on the fake L2: a 31-byte hash of the secret. The real Vault address derives from
 * its deployment instance, so `AztecVaultChain` computes its own.
 */
export function fakeVaultAddress(secret: string): string {
  return `0x${Buffer.from(sha256(Buffer.from(secret)))
    .subarray(0, 31)
    .toString("hex")}`
}

export interface Cosignature {
  vault: bigint
  amount: bigint
  recipient: bigint
  nonce: bigint
  expiresAt: bigint
}

export async function cosignHash(c: Cosignature): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [c.vault, c.amount, c.recipient, c.nonce, c.expiresAt].map((v) => new Fr(v)),
    COSIGN_SEPARATOR,
  )
}

export async function recoveryHash(
  vault: bigint,
  newController: bigint,
  nonce: bigint,
): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [vault, newController, nonce].map((v) => new Fr(v)),
    RECOVERY_SEPARATOR,
  )
}

/** The signature `recover_control(new_controller, nonce, signature)` takes. */
export async function signRecovery(
  recoverySecret: bigint,
  vault: bigint,
  newController: bigint,
  nonce: bigint,
): Promise<{ s: Buffer; e: Buffer }> {
  const hash = await recoveryHash(vault, newController, nonce)
  const sig = await new Schnorr().constructSignature(hash, new GrumpkinScalar(recoverySecret))
  return { s: Buffer.from(sig.s), e: Buffer.from(sig.e) }
}
