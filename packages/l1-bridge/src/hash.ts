import { sha256 } from "@noble/hashes/sha256";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import type { Fr } from "@aztec/aztec.js/fields";

import { DOMAIN_MAGIC } from "./constants.js";

/**
 * Constant secret hash for NO_SECRET design
 * This is poseidon2Hash([Fr.ZERO], GeneratorIndex.SECRET_HASH) - publicly known
 * Computed using Aztec's computeSecretHash(Fr.ZERO) which uses Poseidon2
 * Security comes from contentHash verification, not secret knowledge
 */
export const CONSTANT_SECRET_HASH =
  "0x001dc7b0244cb71a4609d526300ba6771064bd046848666f7bfe577053d630c5" as const;

/**
 * Constant secret preimage for L2 claim
 * Aztec protocol internally computes hash(0) to verify against secretHash
 */
export const CONSTANT_SECRET = 0n;

/**
 * Compute sha256 hash and convert to Aztec Field (< 2^254)
 * Matches the Solidity and Noir implementations
 *
 * @param data The data to hash
 * @returns The hash as a hex string (with 0x prefix), with top byte cleared
 */
export function sha256ToField(data: Uint8Array): `0x${string}` {
  const hash = sha256(data);
  // Clear top byte (make it < 2^248 for Field compatibility)
  // This matches Aztec's pattern: prepend a zero byte to bytes31(sha256)
  hash[0] = 0;
  return `0x${bytesToHex(hash)}` as `0x${string}`;
}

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
  portal: `0x${string}`,
  recipient: `0x${string}`,
  derivationIndex: bigint,
  chainId: bigint
): `0x${string}` {
  // Build the 84-byte preimage
  const data = new Uint8Array(84);

  // DOMAIN_MAGIC (16 bytes)
  data.set(DOMAIN_MAGIC, 0);

  // chainId (8 bytes, big-endian)
  const chainIdBytes = bigIntToBytes(chainId, 8);
  data.set(chainIdBytes, 16);

  // portal (20 bytes)
  const portalBytes = hexToBytes(portal.slice(2).padStart(40, "0"));
  data.set(portalBytes, 24);

  // recipient (32 bytes)
  const recipientBytes = hexToBytes(recipient.slice(2).padStart(64, "0"));
  data.set(recipientBytes, 44);

  // derivationIndex (8 bytes, big-endian)
  const indexBytes = bigIntToBytes(derivationIndex, 8);
  data.set(indexBytes, 76);

  return sha256ToField(data);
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
export function computeClaimContentHash(
  recipientHash: `0x${string}`,
  amount: bigint
): `0x${string}` {
  // Compute selector: keccak256("claim(bytes32,uint256)")[0:4]
  const selectorPreimage = new TextEncoder().encode("claim(bytes32,uint256)");
  const selectorHash = keccak_256(selectorPreimage);
  const selector = selectorHash.slice(0, 4);

  // recipientHash as 32-byte
  const recipientHashBytes = hexToBytes(recipientHash.slice(2).padStart(64, "0"));

  // amount as 32-byte big-endian
  const amountBytes = bigIntToBytes(amount, 32);

  // Build 68-byte preimage: selector(4) || recipientHash(32) || amount(32)
  const data = new Uint8Array(68);
  data.set(selector, 0);
  data.set(recipientHashBytes, 4);
  data.set(amountBytes, 36);

  return sha256ToField(data);
}

/**
 * Convert a bigint to a byte array (big-endian)
 */
function bigIntToBytes(value: bigint, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let remaining = value;
  for (let i = length - 1; i >= 0; i--) {
    bytes[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}
