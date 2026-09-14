/**
 * Campaign account keys: the secp256k1 "bootstrap" EOA and the Registry wire-name hash, in plain
 * `viem`, so this app needs none of `@obsidion/front-core`'s dependency tree. The master key itself
 * comes from `@obsidion/passkey-web` (`deriveMskHexFromPrf`, pinned to sdk's `Fr` derivation by
 * shared vectors).
 *
 * The bootstrap derivation is byte-identical to the wallet's, so the SAME passkey yields the SAME
 * account: `deriveBootstrapKey` under the `"oxide:l1-bootstrap"` label (`@obsidion/front-core`). The
 * OxideAccount is CREATE2-predicted from that EOA, and the account-service keyId IS that EOA, so the
 * campaign reserves a name under the exact keyId the wallet will present at `/claim`. The claim
 * server's global reservation lock keys on that keyId, so the wallet is recognized as the SAME owner
 * (never `name_reserved`) and issued the claim — no reservation token is handed across, the shared
 * credential is the whole link. Any drift in the label silently derives a DIFFERENT account and
 * breaks the hand-off.
 */

import { OXIDE_L1_BOOTSTRAP_KEY_LABEL } from "@obsidion/core/constants"
import { concatHex, type Hex, keccak256, namehash, stringToHex } from "viem"
import { privateKeyToAccount } from "viem/accounts"

/** secp256k1 group order — bootstrap keys are secp256k1 EOAs. */
const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

/** 0x-prefixed left-padded 32-byte hex of a scalar. */
function bytes32(value: bigint): Hex {
  return `0x${value.toString(16).padStart(64, "0")}`
}

/**
 * Domain-separated scalar `keccak256(secretHex ‖ utf8(label)) mod order`, floored to 1. Mirrors
 * `oxideAccountKeys.deriveScalar`.
 */
function deriveScalar(secretHex: Hex, label: string, order: bigint): bigint {
  const scalar = BigInt(keccak256(concatHex([secretHex, stringToHex(label)]))) % order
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
  return privateKeyToAccount(
    bytes32(deriveScalar(msk, OXIDE_L1_BOOTSTRAP_KEY_LABEL, SECP256K1_ORDER)),
  )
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
