import { Fr } from "@aztec/aztec.js/fields";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
export interface QuoteParams {
    fpcAddress: AztecAddress;
    acceptedAsset: AztecAddress;
    fjFeeAmount: bigint;
    aaPaymentAmount: bigint;
    validUntil: bigint;
    userAddress: AztecAddress;
}
/**
 * Signs quote messages for FPCMultiAsset transactions.
 *
 * Quote hash preimage (must match assert_valid_quote in main.nr):
 *   computeInnerAuthWitHash([DOMAIN_SEP, fpc_address, accepted_asset,
 *     fj_fee_amount, aa_payment_amount, valid_until, user_address])
 */
export declare class QuoteSigner {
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
     * Compute the quote hash matching the contract's hash computation.
     */
    static computeQuoteHash(params: QuoteParams): Promise<Fr>;
    /**
     * Sign a quote.
     *
     * @returns 64-byte Schnorr signature
     */
    signQuote(params: QuoteParams): Promise<Buffer>;
}
//# sourceMappingURL=quoteSigner.d.ts.map