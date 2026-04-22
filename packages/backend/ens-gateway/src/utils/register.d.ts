export interface RegistrationInput {
    username: string;
    spendingPublicKey: string;
    l2Address: string;
    viewingKeyNodeXpriv: string;
    signature: string;
}
export type ValidationResult = {
    valid: true;
} | {
    valid: false;
    error: string;
};
/**
 * Validate and normalize a username.
 *
 * @returns Normalized username or an error string.
 */
export declare function validateUsername(username: string): {
    username: string;
} | {
    error: string;
};
/**
 * Validate a compressed secp256k1 public key.
 *
 * Checks format (33 bytes, 02/03 prefix) and that it's a valid curve point.
 */
export declare function validateSpendingPublicKey(spendingPublicKey: string): ValidationResult;
/**
 * Validate that a string is a valid BIP-32 extended private key.
 */
export declare function validateViewingKeyNodeXpriv(xpriv: string): ValidationResult;
/**
 * Compute the registration message hash.
 *
 * message = sha256("OBSIDION_ENS_REGISTER:" || username || spendingPublicKey || l2Address || viewingKeyNodeXpriv || refundBasePublicKey)
 */
export declare function computeRegistrationMessageHash(username: string, spendingPublicKey: string, l2Address: string, viewingKeyNodeXpriv: string, refundBasePublicKey?: string): Uint8Array;
/**
 * Verify a registration signature against the expected spending public key.
 *
 * @param signature 65-byte hex string (r || s || v) with optional 0x prefix
 * @param messageHash The sha256 hash of the registration message
 * @param expectedPublicKey The compressed spending public key to verify against
 * @returns `{ valid: true }` or `{ valid: false, error: string }`
 */
export declare function verifyRegistrationSignature(signature: string, messageHash: Uint8Array, expectedPublicKey: string): ValidationResult;
/**
 * Build 65-byte registration signature (r || s || recovery) compatible with
 * register route. Works with @noble/curves v1 (sign returns { r, s, recovery })
 * and v2 (sign returns 64-byte Uint8Array).
 */
export declare function buildRegistrationSignature(curve: {
    sign: (msg: Uint8Array, priv: Uint8Array) => Uint8Array | {
        r: bigint;
        s: bigint;
        recovery: number;
    };
    Signature: new (r: bigint, s: bigint) => {
        addRecoveryBit: (v: number) => {
            recoverPublicKey: (msg: Uint8Array) => {
                toHex: (compressed: boolean) => string;
            };
        };
    };
}, messageHash: Uint8Array, privateKey: Uint8Array, expectedPublicKey: `0x${string}`): `0x${string}`;
export declare function signRegistration(username: string, spendingPublicKey: string, l2Address: string, viewingKeyNodeXpriv: string, privateKey: Uint8Array, refundBasePublicKey?: string): `0x${string}`;
//# sourceMappingURL=register.d.ts.map