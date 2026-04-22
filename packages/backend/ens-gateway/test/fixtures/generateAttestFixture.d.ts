/**
 * Synthetic CBOR attestation & assertion generator for App Attest integration tests.
 *
 * Uses @peculiar/x509 for cert generation with precise control over the
 * Apple nonce extension encoding. Produces CBOR blobs that pass AppAttestVerifier.
 */
export declare const TEST_APP_ID = "apple-app-attest";
/** Get the test root CA PEM. */
export declare function getTestRootCaPem(): Promise<string>;
/**
 * Generate a CBOR-encoded App Attest attestation.
 *
 * The clientDataHash binds (l2Address, taggingPublicKey) together to match
 * the server's attestKey route: SHA-256(`${l2Address}:${taggingPublicKey}`).
 */
export declare function generateAttestation(l2Address: string, taggingPublicKey: string): Promise<{
    attestation: string;
    keyId: string;
    publicKey: string;
}>;
/**
 * Generate a CBOR-encoded App Attest assertion.
 */
export declare function generateAssertion(clientDataHash: string, counter: number): Promise<string>;
//# sourceMappingURL=generateAttestFixture.d.ts.map