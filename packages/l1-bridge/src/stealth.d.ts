/**
 * Stealth Address Key Derivation and ECDH
 *
 * Provides stealth key derivation from Aztec secret keys and ECDH-based
 * stealth tag computation for unlinkable deposits.
 *
 * Privacy model:
 * - Each deposit uses a fresh ephemeral key
 * - ECDH shared secret is computed between ephemeral key and recipient's spending key
 * - stealthTag = sha256ToField(sharedSecret || recipient) — unique per deposit
 * - Only the recipient (with spending private key) can derive the shared secret
 * - An L1 observer cannot link deposits to the same recipient
 */
import { HDKey } from "@scure/bip32";
import { computeStealthTag as _computeStealthTag, computeStealthRecipientHash as _computeStealthRecipientHash } from "./hash.js";
import { Address, Hex } from "viem";
import { AztecAddress } from "@aztec/aztec.js/addresses";
/**
 * Purpose index for BIP-32 derivation of ephemeral deposit keys.
 */
export declare const STEALTH_PURPOSE: {
    /** Ephemeral deposit keys */
    readonly DEPOSIT: 0;
};
/**
 * Refund base keypair for scalar-indexed refund addresses
 */
export interface RefundBaseKeys {
    /** Base private key (secp256k1 scalar) — user-side only, never shared */
    refundBasePrivateKey: bigint;
    /** Base public key (compressed, 33 bytes hex) — shared with gateway at registration */
    refundBasePublicKey: Hex;
}
/**
 * Stealth keypair derived from an Aztec secret key
 */
export interface StealthKeys {
    /** Spending private key (secp256k1 scalar) */
    spendingPrivateKey: bigint;
    /** Spending public key (compressed, 33 bytes hex) */
    spendingPublicKey: Hex;
    /** Viewing private key (secp256k1 scalar) — reserved for future scanning optimization */
    viewingPrivateKey: bigint;
    /** Viewing public key (compressed, 33 bytes hex) */
    viewingPublicKey: Hex;
}
/**
 * Result of scanning stealth deposits for self-recovery
 */
export interface ScannedStealthDeposit {
    nonce: bigint;
    ephemeralPublicKey: Hex;
    sharedSecret: bigint;
    stealthTag: Hex;
    recipientHash: Hex;
}
/**
 * Result of generating stealth deposit parameters
 */
export interface StealthDepositParams {
    /** Ephemeral private key (needed by sender to prove ownership, not shared) */
    ephemeralPrivateKey: bigint;
    /** Ephemeral public key (shared publicly for recipient scanning) */
    ephemeralPublicKey: Hex;
    /** ECDH shared secret */
    sharedSecret: bigint;
    /** Stealth tag — sha256ToField(sharedSecret || recipient) */
    stealthTag: Hex;
    /** Recipient hash using stealth tag */
    recipientHash: Hex;
}
/**
 * Derive stealth keypairs from an Aztec secret key.
 *
 * Uses domain-separated SHA-256 to derive secp256k1 scalars:
 *   spendingKey = sha256("OBSIDION_STEALTH_SPENDING:" || secretKey) mod n
 *   viewingKey  = sha256("OBSIDION_STEALTH_VIEWING:"  || secretKey) mod n
 *
 * @param secretKey The Aztec secret key (as hex string or bigint)
 * @returns Stealth spending and viewing keypairs
 */
export declare function deriveStealthKeys(secretKey: bigint | Hex): StealthKeys;
/**
 * Derive a refund base keypair from an Aztec secret key.
 *
 * The base public key is shared with the gateway at registration. The gateway
 * can compute refund addresses (base_pubkey * index) but cannot derive the
 * private keys needed to spend from them — only the user (who holds the
 * base private key) can do that.
 *
 * @param secretKey The Aztec secret key (as hex string or bigint)
 * @returns Refund base keypair
 */
export declare function deriveRefundBaseKeys(secretKey: bigint | Hex): RefundBaseKeys;
/**
 * Extract a shareable HD viewing key node from a viewing private key.
 *
 * The returned HDKey can be serialized via `.privateExtendedKey` (xpriv string)
 * and shared with a gateway for deterministic stealth address generation.
 * The gateway can generate ephemeral keys but cannot spend funds.
 *
 * Path: m/5564'/{node}'
 *
 * @param viewingPrivateKey The viewing private key (from deriveStealthKeys)
 * @param node Node index for the derivation path (default 0)
 * @returns An HDKey that can derive deterministic ephemeral keys
 */
export declare function extractViewingKeyNode(viewingPrivateKey: bigint, node?: number): HDKey;
/**
 * Generate a deterministic ephemeral private key from an HD viewing key node.
 *
 * Uses ENSIP-11 coin type encoding and splits large nonces for BIP-32 compliance.
 * Path: m/coinTypePart1'/coinTypePart2'/0'/parentNonce'/childNonce'
 *
 * @param viewingKeyNode HD node from extractViewingKeyNode
 * @param nonce Sequential deposit nonce
 * @param chainId L1 chain ID
 * @returns Ephemeral private key as bigint
 */
export declare function generateDeterministicEphemeralKey(viewingKeyNode: HDKey, nonce: bigint, chainId: bigint): bigint;
/**
 * Generate a deterministic refund address using scalar indexing.
 *
 * Computes refund_address = address_of(refundBasePublicKey * (nonce + 2)).
 * The offset of 2 avoids the identity point (0) and trivial base point (1).
 *
 * The gateway can compute these addresses (it knows the public key and nonce)
 * but cannot derive the private keys — only the user (who holds the
 * refundBasePrivateKey) can compute refund_privkey = base_privkey * (nonce + 2).
 *
 * @param refundBasePublicKey Compressed secp256k1 public key (from deriveRefundBaseKeys)
 * @param nonce Sequential deposit nonce
 * @returns Ethereum address for the refund key at this nonce
 */
export declare function generateDeterministicRefundAddress(refundBasePublicKey: Hex, nonce: bigint): Address;
/**
 * Derive the private key for a refund address at a given nonce.
 *
 * refund_privkey = base_privkey * (nonce + 2) mod n
 *
 * Only the user (who holds refundBasePrivateKey) can call this.
 * The resulting key can sign transactions from the refund address
 * to call recover() on a StealthDeposit contract.
 *
 * @param refundBasePrivateKey The base private key (from deriveRefundBaseKeys)
 * @param nonce The deposit nonce
 * @returns The private key for the refund address at this nonce
 */
export declare function deriveRefundPrivateKey(refundBasePrivateKey: bigint, nonce: bigint): bigint;
/**
 * Generate stealth deposit parameters for a recipient.
 *
 * Called by the sender to produce an unlinkable deposit:
 * 1. Generate ephemeral keypair (deterministic if viewingKeyNode provided, random otherwise)
 * 2. Compute ECDH shared secret with recipient's spending public key
 * 3. Derive stealth tag from shared secret and recipient address
 *
 * @param recipientSpendingPubKey Recipient's spending public key (compressed hex)
 * @param recipient The L2 recipient's Aztec address (hex)
 * @param nonce Deposit nonce (unique per deposit)
 * @param portalAddress The L1 portal address
 * @param chainId The L1 chain ID
 * @param viewingKeyNode Optional HD node for deterministic ephemeral key derivation
 * @returns Stealth deposit parameters including ephemeral keys and recipientHash
 */
export declare function generateStealthDeposit(recipientSpendingPubKey: Hex, recipient: AztecAddress, nonce: bigint, portalAddress: Address, chainId: bigint, viewingKeyNode?: HDKey): StealthDepositParams;
/**
 * Scan a range of nonces to recover stealth deposit addresses.
 *
 * Re-derives every stealth address for the given nonce range using the
 * user's secret key. The caller can then compute CREATE2 addresses from
 * the returned recipientHashes and check on-chain for deposits.
 *
 * @param secretKey The Aztec secret key
 * @param recipient The L2 recipient's Aztec address (hex)
 * @param portalAddress The L1 portal address
 * @param chainId The L1 chain ID
 * @param fromNonce Start of nonce range (inclusive)
 * @param toNonce End of nonce range (exclusive)
 * @returns Array of scanned stealth deposits
 */
export declare function scanStealthDeposits(secretKey: bigint | Hex, recipient: AztecAddress, portalAddress: Address, chainId: bigint, fromNonce: bigint, toNonce: bigint): ScannedStealthDeposit[];
/**
 * Check if a deposit is intended for a given recipient.
 *
 * The recipient derives the shared secret from their spending key and the
 * ephemeral public key, then checks if the resulting stealth tag matches.
 *
 * @param spendingPrivateKey Recipient's spending private key
 * @param myAddress Recipient's Aztec address (hex)
 * @param ephemeralPubKey Ephemeral public key from the deposit
 * @param stealthTag Stealth tag from the deposit
 * @returns True if this deposit is for the given recipient
 */
export declare function identifyDeposit(spendingPrivateKey: bigint, myAddress: AztecAddress, ephemeralPubKey: Hex, stealthTag: Hex): boolean;
/**
 * Recover the shared secret for an L2 claim.
 *
 * @param spendingPrivateKey Recipient's spending private key
 * @param ephemeralPubKey Ephemeral public key from the deposit
 * @returns The shared secret (needed for L2 stealth claim)
 */
export declare function recoverSharedSecret(spendingPrivateKey: bigint, ephemeralPubKey: Hex): bigint;
export declare const computeStealthTag: typeof _computeStealthTag;
export declare const computeStealthRecipientHash: typeof _computeStealthRecipientHash;
//# sourceMappingURL=stealth.d.ts.map