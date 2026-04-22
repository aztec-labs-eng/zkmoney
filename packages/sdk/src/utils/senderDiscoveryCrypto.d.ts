/**
 * Grumpkin ECDH encryption for sender-discovery privacy.
 *
 * Encrypts a sender's address so only the intended recipient can decrypt it.
 * Uses the recipient's tagging public key (Grumpkin curve) for ECDH key agreement,
 * then XChaCha20-Poly1305 for authenticated encryption.
 *
 * Shared by mobile sender (encrypt) and SDK receiver (decrypt).
 */
import { GrumpkinScalar, Point } from "@aztec/foundation/curves/grumpkin";
import { Fr } from "@aztec/foundation/curves/bn254";
/**
 * Compute a domain-separated hash of an address.
 * SHA256("OBSIDION_SENDER_DISCOVERY:" + address.toLowerCase()) → 64-char hex.
 */
export declare function computeSenderHash(address: string): string;
/**
 * Encrypt a sender address for a specific recipient using Grumpkin ECDH.
 *
 * Output format (base64): ephemeralPubCompressed (32B) || nonce (24B) || ciphertext
 *
 * @param senderAddress - The sender's L2 address (plaintext)
 * @param recipientPubKey - Recipient's tagging public key (Grumpkin Point)
 * @returns Base64-encoded encrypted payload
 */
export declare function grumpkinEncrypt(senderAddress: string, recipientPubKey: Point): Promise<string>;
/**
 * Decrypt an encrypted sender address using the recipient's tagging secret key.
 *
 * @param encryptedSender - Base64-encoded payload from grumpkinEncrypt
 * @param mySecretKey - Recipient's tagging secret key (GrumpkinScalar)
 * @returns Decrypted sender address string
 * @throws If ciphertext is tampered, ephemeral key is invalid, or format is wrong
 */
export declare function grumpkinDecrypt(encryptedSender: string, mySecretKey: GrumpkinScalar): Promise<string>;
/**
 * Derive the tagging secret key from the account's master secret.
 * Uses the standard Aztec derivation: sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M]).
 *
 * @param secretKey - The account's master secret key (Fr)
 * @returns The derived tagging secret key (GrumpkinScalar)
 */
export declare function deriveTaggingSecretKey(secretKey: Fr): GrumpkinScalar;
//# sourceMappingURL=senderDiscoveryCrypto.d.ts.map