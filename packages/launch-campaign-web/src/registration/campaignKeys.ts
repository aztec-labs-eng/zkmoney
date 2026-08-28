/**
 * Campaign account keys: a passkey-derived identity used to reserve a name through the claim
 * server (`packages/backend/account-service`) and to sign in to this app, without pulling in the
 * wallet's Aztec/PXE stack. Reimplemented in plain `viem` so this package needs none of
 * `@obsidion/front-core`'s dependency tree.
 *
 * Every step is byte-identical to the wallet's, so the SAME passkey yields the SAME account:
 *   - MSK: `deriveMskFromPrfOutput` over the shared `MSK_PRF_SALT` (`@obsidion/sdk`).
 *   - bootstrap EOA: `deriveBootstrapKey` under the `"oxide:l1-bootstrap"` label (`@obsidion/front-core`).
 * The OxideAccount is CREATE2-predicted from that EOA, and the account-service keyId IS that EOA, so
 * the campaign reserves a name under the exact keyId the wallet will present at `/claim`. The claim
 * server's global reservation lock keys on that keyId, so the wallet is recognized as the SAME owner
 * (never `name_reserved`) and issued the claim — no reservation token is handed across, the shared
 * credential is the whole link. Any drift in the salt, the reduction, or the label silently derives a
 * DIFFERENT account and breaks the hand-off.
 */

import { type Hex, hexToBytes, keccak256, namehash, stringToHex, toHex } from "viem"
import { privateKeyToAccount } from "viem/accounts"

/**
 * WebAuthn PRF salt for the MSK — byte-identical to the wallet's `MSK_PRF_SALT`
 * (`@obsidion/sdk` alpha/auth/mskPrf.ts): SHA-256("obsidion.wallet.msk.prf.salt.v1"), precomputed and
 * frozen. Shared on purpose: the campaign and the wallet MUST derive the same MSK from the same
 * passkey, so the name reserved here and the account funded in the wallet are one account. Never
 * change it — a different salt silently derives a different account for the same passkey.
 */
// hexToBytes, not Buffer: this module is client-bundled and the browser has no Buffer polyfill.
export const MSK_PRF_SALT: Uint8Array = hexToBytes(
  "0xa8e51261f6a147fd70b4506ac31275c61255aa4054b8fb72c169a180242fbbc6",
)

/** BN254 (alt_bn128) scalar field order — the same modulus the wallet's MSK (an `Fr`) reduces into. */
const BN254_FR_ORDER =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n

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
    BigInt(keccak256(`${secretHex}${stringToHex(label).slice(2)}` as Hex)) % order
  return scalar === 0n ? 1n : scalar
}

/**
 * The secp256k1 bootstrap EOA — BYTE-IDENTICAL to the wallet's `deriveBootstrapKey`
 * (`@obsidion/front-core` oxideAccountKeys.ts): same MSK + same `"oxide:l1-bootstrap"` label →
 * same EOA. The OxideAccount is CREATE2-predicted from this EOA and the account-service keyId is
 * this EOA, so the label MUST match the wallet's exactly — a different label would predict a
 * different account and present a different keyId, and the wallet could neither re-derive the
 * reserved name's owner nor pass the reservation lock. Never change it.
 */
export function deriveCampaignBootstrapKey(msk: Hex) {
  return privateKeyToAccount(bytes32(deriveScalar(msk, "oxide:l1-bootstrap", SECP256K1_ORDER)))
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
