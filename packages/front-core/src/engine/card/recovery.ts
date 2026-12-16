/**
 * The Vault's recovery key. The wallet derives a P-256 key from the account secret, so a user who
 * lost every passkey but holds the secret can move the Vault to a new account. The Vault holds the
 * public key. The Card System never sees it.
 */
import { p256 } from "@noble/curves/p256"
import { mapHashToField } from "@noble/curves/abstract/modular"
import { hkdf } from "@noble/hashes/hkdf"
import { sha256 } from "@noble/hashes/sha2"
import { cosignDigest } from "./record"

const RECOVERY_INFO = new TextEncoder().encode("zkmoney-vault-recovery/v1")
/** Seconds a recovery signature stays good. */
export const RECOVERY_WINDOW_SECONDS = 600

/** The recovery private key: `HKDF-SHA256(msk, info = "zkmoney-vault-recovery/v1")`, reduced mod n. */
export function deriveRecoveryKey(msk: Uint8Array): Uint8Array {
  return mapHashToField(hkdf(sha256, msk, undefined, RECOVERY_INFO, 48), p256.CURVE.n)
}

/** The public key as the Vault's `setup` takes it: the two coordinates in 128-bit halves. */
export interface RecoveryKeyArg {
  x_hi: bigint
  x_lo: bigint
  y_hi: bigint
  y_lo: bigint
}

export function recoveryKeyArg(privateKey: Uint8Array): RecoveryKeyArg {
  const point = p256.getPublicKey(privateKey, false)
  const half = (from: number): bigint =>
    BigInt(
      `0x${Array.from(point.subarray(from, from + 16), (b) => b.toString(16).padStart(2, "0")).join(
        "",
      )}`,
    )
  return { x_hi: half(1), x_lo: half(17), y_hi: half(33), y_lo: half(49) }
}

/** The recovery key's signature that makes `newCardholder` the cardholder of `vault`. */
export function signRecovery(
  privateKey: Uint8Array,
  input: { vault: bigint; newCardholder: bigint; nonce: bigint; expiry: bigint },
): Uint8Array {
  const digest = cosignDigest({
    vault: input.vault,
    action: "recover",
    arg: input.newCardholder,
    arg2: 0n,
    amount: 0n,
    nonce: input.nonce,
    expiry: input.expiry,
  })
  return p256.sign(digest, privateKey, { lowS: true }).toCompactRawBytes()
}
