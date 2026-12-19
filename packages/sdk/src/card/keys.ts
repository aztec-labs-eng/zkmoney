import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { ed25519 } from "@noble/curves/ed25519"
import { sha256 } from "@noble/hashes/sha256"
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils"

export type CardAuthProfile =
  | { profile: "initial_v1" }
  | {
      profile: "rotated_v2"
      salt: Uint8Array
    }

/** Consumes the verified wallet MSK. Rotation never changes the Vault derivation. */
export function deriveCardAuth(masterSecret: Fr, profile: CardAuthProfile) {
  if (profile.profile === "rotated_v2" && profile.salt.length !== 32) {
    throw new Error("Card authentication salt must contain 32 bytes")
  }
  const seed = sha256(
    concatBytes(
      masterSecret.toBuffer(),
      utf8ToBytes(
        profile.profile === "initial_v1" ? "zkmoney-card-auth-v1" : "zkmoney-card-auth-v2",
      ),
      ...(profile.profile === "rotated_v2" ? [profile.salt] : []),
    ),
  )
  let destroyed = false
  return {
    publicKey: ed25519.getPublicKey(seed),
    sign: (message: Uint8Array) => {
      if (destroyed) throw new Error("Card authentication key was destroyed")
      return ed25519.sign(message, seed)
    },
    destroy: () => {
      destroyed = true
      seed.fill(0)
    },
  }
}

/** Fixed-width wallet-wide index. The caller must durably allocate it before deployment. */
export function deriveCardVault(masterSecret: Fr, index: bigint) {
  if (index < 0n || index > 0xffffffffffffffffn) throw new Error("Invalid CardVault index")
  const encoded = new Uint8Array(8)
  new DataView(encoded.buffer).setBigUint64(0, index, false)
  const derive = (label: string) =>
    sha256ToField([masterSecret.toBuffer(), Buffer.from(label, "utf8"), Buffer.from(encoded)])
  return {
    version: 1 as const,
    index,
    secret: derive("zkmoney-card-vault-secret-v1"),
    salt: derive("zkmoney-card-vault-salt-v1"),
  }
}
