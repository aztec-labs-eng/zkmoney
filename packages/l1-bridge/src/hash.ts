import { hexToBytes } from "@noble/hashes/utils"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import { keccak256 } from "@aztec/foundation/crypto/keccak"
import { Fr } from "@aztec/aztec.js/fields"

import { DOMAIN_MAGIC } from "./constants.js"
import { Address, Hex } from "viem"
import { bigIntToBytes } from "./utils.js"
import { AztecAddress } from "@aztec/aztec.js/addresses"

/**
 * Constant secret hash for NO_SECRET design
 * This is poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH) - publicly known
 * Computed using Aztec's computeSecretHash(Fr.ZERO) which uses Poseidon2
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
 * Compute recipientHash with domain separator for collision resistance
 * Layout (84 bytes): DOMAIN_MAGIC(16) || chainId(8) || portal(20) || recipient(32) || index(8)
 *
 * Must match BridgePolicy.sol::computeRecipientHash and L2 bridge::compute_recipient_hash
 *
 * @param portal The TokenPortal address (L1)
 * @param recipient The Aztec recipient address (L2)
 * @param derivationIndex The EOA derivation index
 * @param chainId The L1 chain ID
 * @returns The recipientHash as a hex string
 */
export function computeRecipientHash(
  portal: Address,
  recipient: Address,
  derivationIndex: bigint,
  chainId: bigint,
): Hex {
  // Build the 84-byte preimage
  const data = new Uint8Array(84)

  // DOMAIN_MAGIC (16 bytes)
  data.set(DOMAIN_MAGIC, 0)

  // chainId (8 bytes, big-endian)
  const chainIdBytes = bigIntToBytes(chainId, 8)
  data.set(chainIdBytes, 16)

  // portal (20 bytes)
  const portalBytes = hexToBytes(portal.slice(2).padStart(40, "0"))
  data.set(portalBytes, 24)

  // recipient (32 bytes)
  const recipientBytes = hexToBytes(recipient.slice(2).padStart(64, "0"))
  data.set(recipientBytes, 44)

  // derivationIndex (8 bytes, big-endian)
  const indexBytes = bigIntToBytes(derivationIndex, 8)
  data.set(indexBytes, 76)

  return sha256ToField([Buffer.from(data)]).toString()
}

/**
 * Compute the content hash for a claim message
 * Format: sha256ToField(selector("claim(bytes32,uint256)") || recipientHash || amount)
 *
 * Must match L1 portal and L2 bridge contentHash computation
 *
 * @param recipientHash The recipient hash (computed via computeRecipientHash)
 * @param amount The amount to claim
 * @returns The content hash as a hex string
 */
export function computeClaimContentHash(recipientHash: Hex, amount: bigint): Hex {
  // Compute selector: keccak256("claim(bytes32,uint256)")[0:4]
  const selectorPreimage = new TextEncoder().encode("claim(bytes32,uint256)")
  const selectorHash = keccak256(Buffer.from(selectorPreimage))
  const selector = Uint8Array.prototype.slice.call(selectorHash, 0, 4)

  // recipientHash as 32-byte
  const recipientHashBytes = hexToBytes(recipientHash.slice(2).padStart(64, "0"))

  // amount as 32-byte big-endian
  const amountBytes = bigIntToBytes(amount, 32)

  // Build 68-byte preimage: selector(4) || recipientHash(32) || amount(32)
  const data = new Uint8Array(68)
  data.set(selector, 0)
  data.set(recipientHashBytes, 4)
  data.set(amountBytes, 36)

  return sha256ToField([Buffer.from(data)]).toString()
}

/**
 * Compute stealth tag: sha256ToField(salt(32) || recipient(32))
 *
 * This is the core privacy primitive — the stealth tag replaces the raw
 * recipient address in the recipientHash, making deposits unlinkable.
 *
 * The `salt` is derived from the ECDH shared point between the sender's
 * ephemeral key and the recipient's spending public key; here it is used
 * as a per-deposit salt that binds the tag to the recipient.
 *
 * Must match Noir compute_stealth_tag and stealth.ts computeStealthTag.
 *
 * @param salt The per-deposit salt (ECDH-derived)
 * @param recipient The Aztec recipient address (L2)
 * @returns The stealth tag as a hex string
 */
export function computeStealthTag(salt: bigint, recipient: AztecAddress): Hex {
  const data = new Uint8Array(64)

  // Reduce salt mod Fr to match Noir's Field semantics
  const reducedSalt = salt % Fr.MODULUS
  const saltBytes = bigIntToBytes(reducedSalt, 32)
  data.set(saltBytes, 0)

  // recipient (32 bytes)
  const recipientBytes = hexToBytes(recipient.toString().slice(2).padStart(64, "0"))
  data.set(recipientBytes, 32)

  return sha256ToField([Buffer.from(data)]).toString()
}

/**
 * Compute stealth recipient hash with domain separator
 * Same layout as computeRecipientHash but with stealthTag replacing recipient
 * and nonce replacing derivationIndex.
 *
 * Layout (84 bytes): DOMAIN_MAGIC(16) || chainId(8) || portal(20) || stealthTag(32) || nonce(8)
 *
 * Must match Noir compute_stealth_recipient_hash.
 *
 * @param portal The TokenPortal address (L1)
 * @param stealthTag The stealth tag (replaces raw recipient)
 * @param nonce Deposit nonce (replaces derivationIndex)
 * @param chainId The L1 chain ID
 * @returns The recipientHash as a hex string
 */
export function computeStealthRecipientHash(
  portal: Address,
  stealthTag: Hex,
  nonce: bigint,
  chainId: bigint,
): Hex {
  const data = new Uint8Array(84)

  // DOMAIN_MAGIC (16 bytes)
  data.set(DOMAIN_MAGIC, 0)

  // chainId (8 bytes, big-endian)
  const chainIdBytes = bigIntToBytes(chainId, 8)
  data.set(chainIdBytes, 16)

  // portal (20 bytes)
  const portalBytes = hexToBytes(portal.slice(2).padStart(40, "0"))
  data.set(portalBytes, 24)

  // stealthTag (32 bytes)
  const tagBytes = hexToBytes(stealthTag.slice(2).padStart(64, "0"))
  data.set(tagBytes, 44)

  // nonce (8 bytes, big-endian)
  const nonceBytes = bigIntToBytes(nonce, 8)
  data.set(nonceBytes, 76)

  return sha256ToField([Buffer.from(data)]).toString()
}
