export declare const LIMB_BITS = 120n;
/**
 * Compute the Barrett reduction parameter μ for a modulus n.
 *
 * μ = floor( 2^(2*numBits + overflowBits) / n )
 *
 * NOTE: overflowBits should match noir-bignum implementation (currently 6 for RSA use in your context).
 */
export declare function computeBarrettReductionParameter(modulus: bigint, numBits?: number, overflowBits?: bigint): bigint;
/**
 * Split an integer into 120-bit limbs (little-endian).
 * @param input BigInt to split
 * @param numBits controls limb count: ceil(numBits / 120)
 */
export declare function splitInto120BitLimbs(input: bigint, numBits: number): bigint[];
/**
 * Convert a BigInt into a fixed number of 120-bit limb hex strings (little-endian).
 * This is what you want for modulus limbs: LIMBS_LEN = ceil(numBits/120).
 */
export declare function bnToLimbStrArray(input: bigint | string, numBits?: number): string[];
/**
 * Compute μ and return a fixed-length limb array whose length matches the modulus limbs.
 *
 * IMPORTANT: We split μ using `numBits` (e.g. 2048), not μ's own bit length.
 * This matches noir-bignum-paramgen which truncates μ to the lowest `numBits`.
 */
export declare function bnToRedcLimbStrArray(modulus: bigint | string, numBits: number, overflowBits?: bigint): string[];
/**
 * Convenience: compute both arrays for an RSA modulus.
 * - public_key_limbs: modulus split into LIMBS_LEN limbs
 * - public_key_redc_limbs: μ split into LIMBS_LEN limbs (truncated)
 */
export declare function makeRsa2048Params(modulus: bigint | string): {
    public_key_limbs: string[];
    public_key_redc_limbs: string[];
};
//# sourceMappingURL=BigNumParamGen.d.ts.map