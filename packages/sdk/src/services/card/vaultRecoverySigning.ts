/** Recovery of a Vault's control from the account secret alone (DP-8, B-UFR-23). */
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { secp256k1 } from "@noble/curves/secp256k1"

/** "recover": the Vault contract's domain of the recovery digest (`card_lib` digests). */
export const RECOVER_DOMAIN = 0x7265636f766572n

/** The digest that the recovery key signs: `poseidon2([RECOVER_DOMAIN, vault, newController, nonce])`. */
export async function recoverDigest(args: {
  vault: bigint
  newController: bigint
  nonce: bigint
}): Promise<bigint> {
  const h = await poseidon2Hash([RECOVER_DOMAIN, args.vault, args.newController, args.nonce])
  return h.toBigInt()
}

const bytes32 = (x: bigint): Uint8Array =>
  Uint8Array.from(Buffer.from(x.toString(16).padStart(64, "0"), "hex"))

/** Signs the recovery digest with the Vault's k1 recovery key: low s, over the 32 digest bytes. */
export async function signRecovery(
  recoverySecret: Uint8Array,
  args: { vault: bigint; newController: bigint; nonce: bigint },
): Promise<{ r: bigint; s: bigint }> {
  const digest = await recoverDigest(args)
  const sig = secp256k1.sign(bytes32(digest), recoverySecret, { prehash: false, lowS: true })
  return { r: sig.r, s: sig.s }
}

