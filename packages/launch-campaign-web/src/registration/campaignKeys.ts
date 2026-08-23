/**
 * Campaign account keys: a passkey-derived identity used to reserve a name through the claim
 * server (`packages/backend/account-service`) and to sign in to this app, without pulling in the
 * wallet's Aztec/PXE stack. The derivation mirrors the wallet's own (`@obsidion/sdk`'s
 * `deriveMskFromPrfOutput` + `@obsidion/front-core`'s `deriveBootstrapKey`/`composeWireNameHash`,
 * registration-fee.md), reimplemented here in plain `viem` so this package needs none of
 * `@obsidion/front-core`'s dependency tree for what is, for this app, a throwaway reservation
 * credential — the real Oxide account (and its SIPA deposit) is created fresh by the wallet at
 * hand-off, which is why identical derivation isn't required, only the identical ALGORITHM (so the
 * account-service sees a real bootstrap-key signature, not a stand-in scheme).
 *
 * This is NOT the wallet's bootstrap key: it is this app's own campaign-scoped credential, rooted in
 * its own passkey. `/domain/sign`'s bootstrap-key gate only requires a real secp256k1 signature over
 * its preimage (see backend `BootstrapKeyCredential`) — it does not require the signer to be the
 * eventual Registry owner, so a device credential minted here is a legitimate caller.
 */

import { type Hex, keccak256, namehash, toHex } from "viem"
import { privateKeyToAccount } from "viem/accounts"

/**
 * WebAuthn PRF salt for the campaign MSK — SHA-256("zk.money.campaign.msk.prf.salt.v1"), precomputed
 * and frozen like the wallet's own `MSK_PRF_SALT`. Never change: every campaign identity derives
 * from it, and a different salt silently mints a different identity for the same passkey.
 */
export const CAMPAIGN_MSK_PRF_SALT: Uint8Array = new Uint8Array(
  Buffer.from("1a90924a8f1c0705a418396b33155f5b1e9aff668fd254cbc87354d4c4de10f1", "hex"),
)

/** BN254 (alt_bn128) scalar field order — the same modulus the wallet's MSK (an `Fr`) reduces into. */
const BN254_FR_ORDER = 21888242871839275222246405745257275088548364400416034343698204186575808495617n

/** secp256k1 group order — bootstrap keys are secp256k1 EOAs. */
const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

/** 0x-prefixed left-padded 32-byte hex of a scalar. */
function bytes32(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}`
}

/**
 * The campaign MSK: the WebAuthn PRF output (32 uniformly random bytes) reduced into the BN254
 * scalar field, mirroring `deriveMskFromPrfOutput`. Requires exactly 32 bytes — a shorter/longer
 * value means a corrupt PRF slot, which must fail rather than silently reduce.
 */
export function deriveCampaignMsk(prfOutput: Uint8Array): Hex {
  if (prfOutput.length !== 32) {
    throw new Error(`PRF output must be exactly 32 bytes, got ${prfOutput.length}`)
  }
  const scalar = BigInt(toHex(prfOutput)) % BN254_FR_ORDER
  return bytes32(scalar)
}

/**
 * Domain-separated scalar `keccak256(secretHex ‖ utf8(label)) mod order`, floored to 1. Mirrors
 * `oxideAccountKeys.deriveScalar`.
 */
function deriveScalar(secretHex: Hex, label: string, order: bigint): bigint {
  const scalar =
    BigInt(keccak256(`${secretHex}${Buffer.from(label, "utf8").toString("hex")}` as Hex)) % order
  return scalar === 0n ? 1n : scalar
}

/** The secp256k1 EOA this campaign identity signs `/domain/sign` requests with. */
export function deriveCampaignBootstrapKey(msk: Hex) {
  return privateKeyToAccount(bytes32(deriveScalar(msk, "zk.money:campaign-bootstrap", SECP256K1_ORDER)))
}

/**
 * Compose the oxide Registry wire-domain node from a bare tag, mirroring front-core's
 * `composeWireNameHash` (registration-fee.md): raw ENS `namehash` (no normalize) over
 * `${bareTag}.${ensDomain}`, byte-identical to what the claim server and the wallet both hash.
 */
export function composeWireNameHash(bareTag: string, ensDomain: string): Hex {
  const tag = bareTag.trim()
  const domain = ensDomain.trim()
  if (!tag) throw new Error("composeWireNameHash: empty tag")
  if (!domain) throw new Error("composeWireNameHash: empty ensDomain")
  const suffix = `.${domain}`
  const fqdn = tag.endsWith(suffix) ? tag : `${tag}${suffix}`
  return namehash(fqdn)
}
