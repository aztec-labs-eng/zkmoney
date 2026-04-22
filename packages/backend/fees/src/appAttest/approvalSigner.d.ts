import { FieldLike } from "@aztec/aztec.js/abi";
/**
 * Signs approval messages for App Attest FPC transactions.
 *
 * Message format (must match lib.nr):
 *   hash = Poseidon2WithSeparator([date, txIndex, userIdHash, tpkMHash], SPONSOR_SELECTOR)
 *   signature = schnorr.constructSignature(hash.toBeBytes(), privateKey)
 */
export declare class ApprovalSigner {
    private privateKey;
    private schnorr;
    constructor(privateKeyBytes: Buffer);
    /**
     * Get the Grumpkin public key (x, y as 32-byte Buffers).
     */
    getPublicKey(): Promise<{
        x: Buffer;
        y: Buffer;
    }>;
    /**
     * Compute the Poseidon2 hash of approval fields as a 32-byte BE buffer.
     * Must match lib.nr's verify_app_attest_approval.
     */
    static computeApprovalHash(date: number, txIndex: number, userIdHash: Uint8Array | FieldLike, tpkMHash: Uint8Array | FieldLike): Promise<Buffer>;
    /**
     * Sign an approval message.
     *
     * @param date       - YYYYMMDD integer for the UTC date
     * @param txIndex    - 0-based transaction index within the daily window
     * @param userIdHash - 32-byte user ID hash (SHA256 of P256 pubkey)
     * @param tpkMHash   - 32-byte Poseidon2 hash of the user's master tagging public key
     * @returns 64-byte Schnorr signature
     */
    signApproval(date: number, txIndex: number, userIdHash: Uint8Array | FieldLike, tpkMHash: Uint8Array | FieldLike): Promise<Buffer>;
}
//# sourceMappingURL=approvalSigner.d.ts.map