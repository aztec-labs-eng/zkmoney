// Cross-chain hash adapters. Byte layouts are owned by the vendored
// `@oxide/tee` package — this file only converts between obsidion-side types
// (bigint / viem `Address` / `Hex`) and oxide's typed surface (Fr /
// EthAddress / AztecAddress) so the SDK, front-core, and relayer call sites
// don't have to move.
//
// Two helpers stay obsidion-side because oxide doesn't export them:
//   - `computeStealthTag` — defined in oxide's content_hash.ts but
//     un-exported. Re-implementing it here keeps obsidion compileable
//     without a vendor edit. Parity vs. oxide is enforced by the JSON
//     vectors in `oxide-parity.test.ts`.
//   - `computeRegisterSignerContentHash` — mirrors the L1→L2 message
//     digest L1's `TEERegistrationLib` emits for `registerTee`. No
//     internal caller; exported for downstream consumers that want to
//     verify register-signer message membership.
//
// Source of truth for the cross-impl bytes is
// `vendor/oxide/yarn-project/oxide-lib/src/content_hash.ts`.

import { Fr } from "@aztec/aztec.js/fields"
import { keccak256 } from "@aztec/foundation/crypto/keccak"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import { EthAddress } from "@aztec/foundation/eth-address"
import { hexToBytes } from "@noble/hashes/utils"

import {
  computeRecipientHash as oxideComputeStealthRecipientHash,
  getClaimContentHash as oxideGetClaimContentHash,
  getWithdrawContentHash as oxideGetWithdrawContentHash,
} from "@oxide/oxide-lib/content_hash.js"
import { PORTAL_CONSTANT_SECRET_HASH } from "@oxide/oxide-lib/oxide_constants.gen.js"

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Address, Hex, toHex } from "viem"

/**
 * Constant secret hash for the NO_SECRET design — re-exported from oxide
 * as the single source of truth. `PORTAL_CONSTANT_SECRET_HASH` is the bigint
 * `poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH)`, rendered as a
 * 32-byte hex string.
 */
export const CONSTANT_SECRET_HASH = toHex(PORTAL_CONSTANT_SECRET_HASH, { size: 32 })

/**
 * Constant secret preimage for L2 claim. Aztec protocol internally computes
 * `hash(0)` and verifies against `CONSTANT_SECRET_HASH`.
 */
export const CONSTANT_SECRET = 0n

// ---------------------------------------------------------------------------
// Type-conversion helpers — bridge obsidion's bigint/Address/Hex surface to
// oxide's Fr/EthAddress/AztecAddress.
// ---------------------------------------------------------------------------

function frFromBigInt(value: bigint): Fr {
  if (value < 0n) throw new Error(`non-negative required, got ${value}`)
  // Reduce modulo Fr to match obsidion's pre-vendor behavior (oversized
  // sharedSecret values are wrapped, not rejected).
  return new Fr(value % Fr.MODULUS)
}

function ethAddressFromHex(address: Address): EthAddress {
  return EthAddress.fromString(address)
}

/**
 * Several obsidion call sites (e.g. `stealth.test.ts`, the test helpers)
 * pass a `0x…` hex string where the TS signature says `AztecAddress`. The
 * pre-vendor hash module silently accepted that via `recipient.toString()`;
 * oxide's vendored helpers call `recipient.toField()` and reject strings.
 * Normalize at the adapter boundary so loose call shapes keep working.
 */
function aztecAddressFrom(value: AztecAddress | `0x${string}`): AztecAddress {
  return typeof value === "string" ? AztecAddress.fromStringUnsafe(value) : value
}

// ---------------------------------------------------------------------------
// Stealth tag (64-byte preimage) — kept obsidion-side because oxide does not
// export its internal `computeStealthTag`.
// ---------------------------------------------------------------------------

/**
 * `stealth_tag = sha256ToField(shared_secret(32) || recipient(32))`
 *
 * Mirror of oxide's `computeStealthTag` (un-exported there). Parity is
 * enforced by `oxide-parity.test.ts` against the JSON vector fixture.
 */
export function computeStealthTag(sharedSecret: bigint, recipient: AztecAddress): Hex {
  const data = new Uint8Array(64)
  data.set(frFromBigInt(sharedSecret).toBuffer(), 0)
  const recipientBytes = hexToBytes(
    aztecAddressFrom(recipient as AztecAddress | `0x${string}`).toString().slice(2).padStart(64, "0"),
  )
  data.set(recipientBytes, 32)
  return sha256ToField([Buffer.from(data)]).toString() as Hex
}

// ---------------------------------------------------------------------------
// Recipient hash (112-byte preimage) — routes through vendored.
// ---------------------------------------------------------------------------

export function computeStealthRecipientHash(
  sharedSecret: bigint,
  recipient: AztecAddress,
  // NOTE: portal + l1ChainId are accepted for caller compatibility but no longer
  // bound into the hash domain — oxide's v4.3.0 dropped L1-context binding
  // (commit ade5dbd "Update to 4.3.0 stable"). Hash output values differ from
  // rc.1 for the same inputs. The L1 portal contract is expected to match.
  _portal: Address,
  _l1ChainId: bigint,
): Hex {
  return oxideComputeStealthRecipientHash(
    frFromBigInt(sharedSecret),
    aztecAddressFrom(recipient as AztecAddress | `0x${string}`),
  ).toString() as Hex
}

/**
 * Backward-compat shim — pre-stealth recipient hash with `derivationIndex`.
 *
 * @deprecated Use `computeStealthRecipientHash` directly.
 */
export function computeRecipientHash(
  portal: Address,
  recipient: Hex,
  derivationIndex: bigint,
  chainId: bigint,
): Hex {
  return computeStealthRecipientHash(
    derivationIndex,
    AztecAddress.fromStringUnsafe(recipient),
    portal,
    chainId,
  )
}

// ---------------------------------------------------------------------------
// Claim + withdraw content hashes — routes through vendored.
// ---------------------------------------------------------------------------

export function computeClaimContentHash(recipientHash: Hex, amount: bigint): Hex {
  return oxideGetClaimContentHash(Fr.fromHexString(recipientHash), amount).toString() as Hex
}

export function computeWithdrawContentHash(
  l1Recipient: Address,
  amount: bigint,
  // v5 binds the withdrawal-fee tips + per-withdrawal randomness into the content hash
  // (selector `tippedWithdraw(address,uint256,uint256,uint256,uint256)`). Direct obsidion
  // withdrawals carry zero tips; `randomness` is the value the L2 token emitted for the
  // withdrawal (seed-derived via `next_randomness`).
  processorTip: bigint,
  proverTip: bigint,
  randomness: Fr,
): Hex {
  return oxideGetWithdrawContentHash(
    ethAddressFromHex(l1Recipient),
    amount,
    processorTip,
    proverTip,
    randomness,
  ).toString() as Hex
}

// ---------------------------------------------------------------------------
// Register-signer content hash — kept obsidion-side. No oxide analog; the
// `consume_signer_registration` seam this drives is replaced by oxide's
// `registerTee`/`addTee` machinery elsewhere.
// ---------------------------------------------------------------------------

function be32(value: bigint): Uint8Array {
  if (value < 0n) throw new Error(`non-negative required, got ${value}`)
  const out = new Uint8Array(32)
  let v = value
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  if (v !== 0n) throw new Error(`value ${value} overflows 32 bytes`)
  return out
}

/**
 * Mirror of L1 `TEERegistrationLib`'s register-signer message content hash.
 * Upstream `TEEPortal.registerTee` at 6f6cf248 emits the L1→L2 inbox message
 * with `sha256ToField(abi.encodeWithSignature("register_signer(bytes32,bytes32)",
 * x, y))` — the eth address is derived on-chain from the pubkey and is NOT
 * part of the message preimage. Helper unused internally today, but exported
 * via `@obsidion/l1-bridge/hash` for any downstream consumer that wants to
 * verify membership without re-implementing the digest.
 */
export function computeRegisterSignerContentHash(
  pubKeyX: bigint,
  pubKeyY: bigint,
): Hex {
  const selectorPreimage = new TextEncoder().encode("register_signer(bytes32,bytes32)")
  const selectorHash = keccak256(Buffer.from(selectorPreimage))
  const selector = Uint8Array.prototype.slice.call(selectorHash, 0, 4)

  const data = new Uint8Array(68)
  data.set(selector, 0)
  data.set(be32(pubKeyX % Fr.MODULUS), 4)
  data.set(be32(pubKeyY % Fr.MODULUS), 36)

  return sha256ToField([Buffer.from(data)]).toString() as Hex
}
