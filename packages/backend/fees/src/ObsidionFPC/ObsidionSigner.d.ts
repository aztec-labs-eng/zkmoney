import { Fr } from "@aztec/aztec.js/fields";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import type { FieldLike } from "@aztec/aztec.js/abi";
/**
 * Function selectors used as Poseidon2 domain separators.
 * Must match the globals in obsidion_fpc/main.nr.
 */
export declare const SPONSOR_SELECTOR = 2779480465;
export declare const QUOTE_SELECTOR = 2728411256;
export interface QuoteParams {
    fpcAddress: AztecAddress;
    acceptedAsset: AztecAddress;
    fjFeeAmount: bigint;
    aaPaymentAmount: bigint;
    validUntil: bigint;
    userAddress: AztecAddress;
}
/**
 * Unified signer for ObsidionFPC — handles both sponsor and quote flows
 * using Poseidon2 with the function selector as domain separator.
 */
export declare class ObsidionSigner {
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
     * Get public key as Fr values (for contract constructor).
     */
    getPublicKeyFr(): Promise<{
        x: Fr;
        y: Fr;
    }>;
    /**
     * Compute the Poseidon2 hash for a sponsor approval.
     * Must match lib.nr's verify_app_attest_approval with SPONSOR_SELECTOR.
     */
    static computeSponsorHash(date: number, txIndex: number, userIdHash: FieldLike, tpkMHash: FieldLike): Promise<Buffer>;
    /**
     * Sign a sponsor approval.
     *
     * @returns 64-byte Schnorr signature
     */
    signSponsorApproval(date: number, txIndex: number, userIdHash: FieldLike, tpkMHash: FieldLike): Promise<Buffer>;
    /**
     * Compute the Poseidon2 hash for a quote.
     * Must match lib.nr's assert_valid_quote with QUOTE_SELECTOR.
     */
    static computeQuoteHash(params: QuoteParams): Promise<Fr>;
    /**
     * Sign a quote.
     *
     * @returns 64-byte Schnorr signature
     */
    signQuote(params: QuoteParams): Promise<Buffer>;
}
//# sourceMappingURL=ObsidionSigner.d.ts.map