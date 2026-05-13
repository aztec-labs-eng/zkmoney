import { Fr } from "@aztec/aztec.js/fields"
import { keccak256 } from "@aztec/foundation/crypto/keccak"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import { hexToBytes } from "@noble/hashes/utils"

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Address, Hex } from "viem"
import { DOMAIN_MAGIC } from "./constants.js"

// All cross-chain hashes follow oxide's content_hash spec byte-for-byte.
// Source of truth:
//   - oxide/yarn-project/tee/src/oxide/content_hash.ts
//   - oxide/noir-projects/asserted_token_contract/src/content_hash.nr
// Parity is enforced by `test/oxide-parity.test.ts` against
// `test/oxide-parity.vectors.json`.

/**
 * Constant secret hash for the NO_SECRET design.
 *
 * `poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH)` — publicly known.
 * Security comes from `content_hash` binding, not secret knowledge.
 */
export const CONSTANT_SECRET_HASH =
  "0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250" as const

/**
 * Constant secret preimage for L2 claim. Aztec protocol internally computes
 * `hash(0)` and verifies against `CONSTANT_SECRET_HASH`.
 */
export const CONSTANT_SECRET = 0n

// ---------------------------------------------------------------------------
// Internal byte-encoding helpers
// ---------------------------------------------------------------------------

/**
 * Encode a non-negative bigint as a 32-byte big-endian Uint8Array.
 * Throws if `value` overflows 32 bytes. Mirrors oxide's `toBe32`.
 */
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
 * Encode a u128 amount as a 32-byte big-endian Uint8Array, asserting the
 * upper 16 bytes are zero (mirrors oxide's `u128Slot`).
 */
function u128Slot(amount: bigint): Uint8Array {
  const out = be32(amount)
  for (let i = 0; i < 16; i++) {
    if (out[i] !== 0) throw new Error(`amount ${amount} overflows u128`)
  }
  return out
}

/**
 * Encode a 20-byte Ethereum address as a 32-byte big-endian Field — the
 * 20 address bytes occupy the low 20 bytes of the 32-byte slot, zero-padded
 * on the left. Matches `EthAddress.toField().toBe32()` in oxide TS / Noir.
 */
function ethAddressToField32(address: Address): Uint8Array {
  const out = new Uint8Array(32)
  const addrBytes = hexToBytes(address.slice(2).padStart(40, "0"))
  out.set(addrBytes, 12)
  return out
}

function frToBe32(value: bigint): Uint8Array {
  return be32(value % Fr.MODULUS)
}

// ---------------------------------------------------------------------------
// Stealth tag (64-byte preimage)
// ---------------------------------------------------------------------------

/**
 * `stealth_tag = sha256ToField(shared_secret(32) || recipient(32))`
 *
 * The shared secret is `ECDH(ephemeralPriv, spendingPub).x` reduced modulo the
 * BN254 scalar field. Binds `(shared_secret, recipient)` into a single 32-byte
 * tag — the privacy primitive that lets stealth addresses chain back to a
 * recipient without revealing it on L1.
 */
export function computeStealthTag(sharedSecret: bigint, recipient: AztecAddress): Hex {
  const data = new Uint8Array(64)
  data.set(frToBe32(sharedSecret), 0)
  const recipientBytes = hexToBytes(recipient.toString().slice(2).padStart(64, "0"))
  data.set(recipientBytes, 32)
  return sha256ToField([Buffer.from(data)]).toString() as Hex
}

// ---------------------------------------------------------------------------
// Recipient hash (112-byte preimage)
// ---------------------------------------------------------------------------

/**
 * `recipient_hash = sha256ToField(DOMAIN_MAGIC(16) || chainId(32) || portal(32) || stealth_tag(32))`
 *
 * The on-chain stealth identifier carried inside the L1→L2 message. Field
 * widths are 32-byte field-aligned — `chainId` and `portal` are NOT packed
 * (no 8-byte chain id, no 20-byte address; see plan §3.3).
 *
 * Stealth tag is computed internally from `(sharedSecret, recipient)`, matching
 * oxide's `computeStealthRecipientHash` signature so the swap is mechanical.
 */
export function computeStealthRecipientHash(
  sharedSecret: bigint,
  recipient: AztecAddress,
  portal: Address,
  l1ChainId: bigint,
): Hex {
  const tag = computeStealthTag(sharedSecret, recipient)
  const data = new Uint8Array(112)
  data.set(DOMAIN_MAGIC, 0)
  data.set(be32(l1ChainId), 16)
  data.set(ethAddressToField32(portal), 48)
  const tagBytes = hexToBytes(tag.slice(2).padStart(64, "0"))
  data.set(tagBytes, 80)
  return sha256ToField([Buffer.from(data)]).toString() as Hex
}

/**
 * Backward-compat shim — pre-stealth recipient hash with `derivationIndex`.
 *
 * Phase A.2 collapses the legacy `(portal, recipient, derivationIndex, chainId)`
 * shape onto the oxide-shaped `computeStealthRecipientHash`, treating
 * `derivationIndex` as a degenerate `sharedSecret`. Phase D removes this entirely
 * when the call sites in `bridge.test.ts` and `integration.test.ts` migrate.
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
    AztecAddress.fromString(recipient),
    portal,
    chainId,
  )
}

// ---------------------------------------------------------------------------
// Claim content hash (68-byte preimage) — drives the L1→L2 message commit
// ---------------------------------------------------------------------------

/**
 * `claim_content_hash = sha256ToField(selector("claim(bytes32,uint256)") || recipientHash(32) || amount(32))`
 */
export function computeClaimContentHash(recipientHash: Hex, amount: bigint): Hex {
  const selectorPreimage = new TextEncoder().encode("claim(bytes32,uint256)")
  const selectorHash = keccak256(Buffer.from(selectorPreimage))
  const selector = Uint8Array.prototype.slice.call(selectorHash, 0, 4)

  const recipientHashBytes = hexToBytes(recipientHash.slice(2).padStart(64, "0"))
  const amountBytes = u128Slot(amount)

  const data = new Uint8Array(68)
  data.set(selector, 0)
  data.set(recipientHashBytes, 4)
  data.set(amountBytes, 36)

  return sha256ToField([Buffer.from(data)]).toString() as Hex
}

// ---------------------------------------------------------------------------
// Withdraw content hash (68-byte preimage) — drives the L2→L1 message commit
// ---------------------------------------------------------------------------

/**
 * `withdraw_content_hash = sha256ToField(selector("withdraw(address,uint256)") || l1Recipient(32) || amount(32))`
 *
 * Oxide drops the `caller_on_l1` trailing 32-byte zero block from obsidion's
 * legacy 100-byte layout; the L1 portal's `withdraw` is permissionless.
 */
export function computeWithdrawContentHash(l1Recipient: Address, amount: bigint): Hex {
  const selectorPreimage = new TextEncoder().encode("withdraw(address,uint256)")
  const selectorHash = keccak256(Buffer.from(selectorPreimage))
  const selector = Uint8Array.prototype.slice.call(selectorHash, 0, 4)

  const data = new Uint8Array(68)
  data.set(selector, 0)
  data.set(ethAddressToField32(l1Recipient), 4)
  data.set(u128Slot(amount), 36)

  return sha256ToField([Buffer.from(data)]).toString() as Hex
}

// ---------------------------------------------------------------------------
// Register-signer content hash (100-byte preimage)
// ---------------------------------------------------------------------------

/**
 * `register_signer_content_hash = sha256ToField(selector("register_signer(address,bytes32,bytes32)") || tee(32) || pubKeyX(32) || pubKeyY(32))`
 *
 * Used by the future TEE-attested signer registration flow (Phase B stub on
 * the L2 side). Layout pinned now so the seam is stable.
 */
export function computeRegisterSignerContentHash(
  tee: Address,
  pubKeyX: bigint,
  pubKeyY: bigint,
): Hex {
  const selectorPreimage = new TextEncoder().encode("register_signer(address,bytes32,bytes32)")
  const selectorHash = keccak256(Buffer.from(selectorPreimage))
  const selector = Uint8Array.prototype.slice.call(selectorHash, 0, 4)

  const data = new Uint8Array(100)
  data.set(selector, 0)
  data.set(ethAddressToField32(tee), 4)
  data.set(frToBe32(pubKeyX), 36)
  data.set(frToBe32(pubKeyY), 68)

  return sha256ToField([Buffer.from(data)]).toString() as Hex
}
