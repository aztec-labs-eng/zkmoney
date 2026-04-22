import { Address, Hex } from "viem";
import { AztecAddress } from "@aztec/aztec.js/addresses";
/**
 * Constant secret hash for NO_SECRET design
 * This is poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH) - publicly known
 * Computed using Aztec's computeSecretHash(Fr.ZERO) which uses Poseidon2
 * Security comes from contentHash verification, not secret knowledge
 */
export declare const CONSTANT_SECRET_HASH: "0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250";
/**
 * Constant secret preimage for L2 claim
 * Aztec protocol internally computes hash(0) to verify against secretHash
 */
export declare const CONSTANT_SECRET = 0n;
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
export declare function computeRecipientHash(portal: Address, recipient: Address, derivationIndex: bigint, chainId: bigint): Hex;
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
export declare function computeClaimContentHash(recipientHash: Hex, amount: bigint): Hex;
/**
 * Compute stealth tag: sha256ToField(sharedSecret(32) || recipient(32))
 *
 * This is the core privacy primitive — the stealth tag replaces the raw
 * recipient address in the recipientHash, making deposits unlinkable.
 *
 * Must match Noir compute_stealth_tag and stealth.ts computeStealthTag.
 *
 * @param sharedSecret The ECDH shared secret
 * @param recipient The Aztec recipient address (L2)
 * @returns The stealth tag as a hex string
 */
export declare function computeStealthTag(sharedSecret: bigint, recipient: AztecAddress): Hex;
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
export declare function computeStealthRecipientHash(portal: Address, stealthTag: Hex, nonce: bigint, chainId: bigint): Hex;
//# sourceMappingURL=hash.d.ts.map