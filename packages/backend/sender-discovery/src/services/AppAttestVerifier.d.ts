/**
 * AppAttestVerifier — Verifies Apple App Attest attestations.
 *
 * Copied from ens-gateway/src/services/AppAttestVerifier.ts.
 * Only verifyAttestation() is used by sender-discovery (not verifyAssertion).
 *
 * Attestation verification:
 *   1. CBOR-decode the base64 attestation -> { fmt, attStmt: { x5c, receipt }, authData }
 *   2. Verify x5c certificate chain against Apple's App Attest Root CA
 *   3. Verify rpIdHash in authData matches SHA-256(AppID)
 *   4. Compute nonce = SHA-256(authData + clientDataHash), verify in leaf cert OID 1.2.840.113635.100.8.2
 *   5. Extract P256 public key from leaf certificate
 */
export interface AppAttestVerifierOpts {
    rootCaPem?: string;
    appId?: string;
}
export declare class AppAttestVerifier {
    private testMode;
    private rootCaPem;
    private rpIdHash;
    constructor(testMode?: boolean, opts?: AppAttestVerifierOpts);
    /**
     * Verify an Apple App Attest attestation object.
     *
     * @param attestation  Base64-encoded CBOR attestation from DCAppAttestService.attestKey
     * @param clientDataHash  Hex-encoded SHA-256 hash of the challenge data
     * @param keyId  The key identifier from DCAppAttestService.generateKey
     * @returns  { publicKey } on success (hex string of uncompressed P256 key), null on failure
     */
    verifyAttestation(attestation: string, clientDataHash: string, keyId: string): Promise<{
        publicKey: string;
    } | null>;
    isEnabled(): boolean;
}
//# sourceMappingURL=AppAttestVerifier.d.ts.map