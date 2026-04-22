/**
 * AppAttestVerifier — Verifies Apple App Attest attestations and assertions.
 *
 * Attestation verification (verifyAttestation):
 *   1. CBOR-decode the base64 attestation → { fmt, attStmt: { x5c, receipt }, authData }
 *   2. Verify x5c certificate chain against Apple's App Attest Root CA
 *   3. Verify rpIdHash in authData matches SHA-256(AppID)
 *   4. Compute nonce = SHA-256(authData + clientDataHash), verify in leaf cert OID 1.2.840.113635.100.8.2
 *   5. Extract P256 public key from leaf certificate
 *
 * Assertion verification (verifyAssertion):
 *   1. CBOR-decode the base64 assertion → { signature, authenticatorData }
 *   2. Parse authenticatorData → extract counter
 *   3. Compute nonce = SHA-256(authenticatorData || clientDataHash)
 *   4. Verify P256 signature over nonce using stored public key
 *   5. Validate counter > stored counter, update store
 */
import type { PgAppAttestStore } from "../stores/PgAppAttestStore.js";
export interface AppAttestVerifierOpts {
    rootCaPem?: string;
    appId?: string;
}
export declare class AppAttestVerifier {
    private testMode;
    private store;
    private rootCaPem;
    private rpIdHash;
    constructor(testMode?: boolean, store?: PgAppAttestStore | null, opts?: AppAttestVerifierOpts);
    /**
     * Verify an Apple App Attest attestation object.
     *
     * @param attestation  Base64-encoded CBOR attestation from DCAppAttestService.attestKey
     * @param clientDataHash  Hex-encoded SHA-256 hash of the challenge data (l2Address)
     * @param keyId  The key identifier from DCAppAttestService.generateKey
     * @returns  { publicKey } on success (hex string of uncompressed P256 key), null on failure
     */
    verifyAttestation(attestation: string, clientDataHash: string, keyId: string): Promise<{
        publicKey: string;
    } | null>;
    verifyAssertion(assertion: string, clientDataHash: string, keyId: string): Promise<boolean>;
    isEnabled(): boolean;
}
//# sourceMappingURL=AppAttestVerifier.d.ts.map