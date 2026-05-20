import { hexToBytes } from "@noble/hashes/utils"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import { Fr } from "@aztec/aztec.js/fields"

import { DOMAIN_MAGIC } from "./constants.js"
import { Address, Hex } from "viem"
import { bigIntToBytes } from "./utils.js"
import { AztecAddress } from "@aztec/aztec.js/addresses"

/**
 * Constant secret hash for NO_SECRET design
 * This is poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH) - publicly known
 * Security comes from contentHash verification, not secret knowledge
 */
export const CONSTANT_SECRET_HASH =
  "0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250" as const

/**
 * Constant secret preimage for L2 claim
 * Aztec protocol internally computes hash(0) to verify against secretHash
 */
export const CONSTANT_SECRET = 0n

/**
 * Compute the stealth recipientHash.
 *
 * Layout (108 bytes):
 *   DOMAIN_MAGIC(16) || chainId(8) || portal(20) || recipient(32) || salt(32)
 *
 * Per-resolution uniqueness is provided by `salt` alone — the gateway
 * generates a fresh ECDH shared secret per resolution by deriving a fresh
 * ephemeral key from its HD path. Two resolutions for the same recipient
 * produce different salts and therefore different recipientHashes (and
 * different CREATE2 addresses). No explicit resolution nonce is needed.
 *
 * Must match Noir `compute_recipient_hash` and the L1 portal's recipientHash.
 *
 * @param portal The L1 TokenPortal address
 * @param recipient The Aztec recipient address (L2)
 * @param salt The blinding factor (ECDH shared secret, reduced to Fr)
 * @param chainId The L1 chain ID
 * @returns The recipientHash as a hex string
 */
export function computeRecipientHash(
  portal: Address,
  recipient: AztecAddress | Hex,
  salt: bigint,
  chainId: bigint,
): Hex {
  const recipientStr = typeof recipient === "string" ? recipient : recipient.toString()
  const data = new Uint8Array(108)

  // DOMAIN_MAGIC (16 bytes)
  data.set(DOMAIN_MAGIC, 0)

  // chainId (8 bytes, big-endian)
  data.set(bigIntToBytes(chainId, 8), 16)

  // portal (20 bytes)
  data.set(hexToBytes(portal.slice(2).padStart(40, "0")), 24)

  // recipient (32 bytes)
  data.set(hexToBytes(recipientStr.slice(2).padStart(64, "0")), 44)

  // salt (32 bytes) — reduce mod Fr to match Noir Field semantics
  const reducedSalt = salt % Fr.MODULUS
  data.set(bigIntToBytes(reducedSalt, 32), 76)

  return sha256ToField([Buffer.from(data)]).toString()
}

/**
 * Compute the claim contentHash.
 *
 * Layout (88 bytes):
 *   DOMAIN_MAGIC(16) || recipientHash(32) || amount(32) || sweepNonce(8)
 *
 * `sweepNonce` is the shared `nonce` value consumed by this particular
 * `StealthDeposit` sweep. It is 0 for the constructor sweep. Later `sweep()`
 * calls use the next shared nonce, which may skip values consumed by signed
 * recovery. It is distinct from the address nonce baked into `recipientHash`.
 *
 * Must match L1 portal `depositToAztec` and L2 bridge `get_claim_content_hash`.
 *
 * @param recipientHash The recipient hash (computed via computeRecipientHash)
 * @param amount The amount swept in this particular L1→L2 message
 * @param sweepNonce Per-sweep counter from the StealthDeposit contract
 * @returns The content hash as a hex string
 */
export function computeClaimContentHash(
  recipientHash: Hex,
  amount: bigint,
  sweepNonce: bigint,
): Hex {
  const data = new Uint8Array(88)

  // DOMAIN_MAGIC (16 bytes)
  data.set(DOMAIN_MAGIC, 0)

  // recipientHash (32 bytes)
  data.set(hexToBytes(recipientHash.slice(2).padStart(64, "0")), 16)

  // amount (32 bytes, big-endian)
  data.set(bigIntToBytes(amount, 32), 48)

  // sweepNonce (8 bytes, big-endian)
  data.set(bigIntToBytes(sweepNonce, 8), 80)

  return sha256ToField([Buffer.from(data)]).toString()
}
