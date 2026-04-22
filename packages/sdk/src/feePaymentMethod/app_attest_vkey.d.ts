import { Fr } from "@aztec/foundation/curves/bn254";
/**
 * Parse the bundled app_attest_chain verification key into 115 Fr fields.
 */
export declare function getAppAttestCertChainVkey(): Fr[];
/**
 * Get the base64-encoded verification key string.
 */
export declare function getAppAttestCertChainVkBase64(): string;
/**
 * Compute the Poseidon2 hash of the cert chain verification key.
 * This is the value that must be passed to the ObsidionFPC constructor.
 */
export declare function getAppAttestCertChainVkeyHash(): Promise<Fr>;
//# sourceMappingURL=app_attest_vkey.d.ts.map