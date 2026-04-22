export type PublicKey = {
    kid: string;
    n: string;
    e: string;
    limbs: {
        public_key_limbs: string[];
        public_key_redc_limbs: string[];
    };
    jwk_id?: `0x${string}`;
};
export type EmailRegistryInfo = {
    address: string;
    chainId: number;
    deploymentHash?: string;
};
export declare class PublicKeyRegistry {
    /**
     * Compute correct Barrett reduction parameter for 2048-bit RSA (35 limbs of 120 bits)
     * Matches the updated noir_rsa v0.10.0 implementation
     * Barrett parameter is 2*NUM_BITS + OVERFLOW_BITS long
     */
    private computeBarrettRedcLimbs;
    getPublicKeyByJwt(jwt: string): Promise<{
        jwk_id: `0x${string}`;
        kid: string;
        n: string;
        e: string;
        limbs: {
            public_key_limbs: string[];
            public_key_redc_limbs: string[];
        };
    }>;
    getPublicKeyByAppleJwt(jwt: string): Promise<{
        jwk_id: `0x${string}`;
        kid: string;
        n: string;
        e: string;
        limbs: {
            public_key_limbs: string[];
            public_key_redc_limbs: string[];
        };
    }>;
    deriveJwkId(n: Uint8Array, e: Uint8Array): Promise<`0x${string}`>;
    getPublicKeys(): Promise<PublicKey[]>;
    getGooglePublicKeys(): Promise<PublicKey[]>;
    getApplePublicKeys(): Promise<PublicKey[]>;
    private getPublicKeysByUrl;
}
//# sourceMappingURL=PublicKeyRegistry.d.ts.map