import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { QuoteSigner } from "./quoteSigner.js";
import type { PriceProvider } from "./priceProvider.js";
export interface QuoteResponse {
    acceptedAsset: string;
    fjAmount: string;
    aaPaymentAmount: string;
    validUntil: number;
    /** Hex-encoded 64-byte Schnorr signature */
    signature: string;
}
/**
 * Orchestrates quote generation for QuoteFPC.
 *
 * Given a fee juice amount, computes the token payment amount using a
 * configurable exchange rate + operator margin, signs the quote, and
 * returns the response.
 */
export declare class QuoteService {
    private signer;
    private fpcAddress;
    private priceProvider;
    /** Operator margin in basis points (e.g., 100 = 1%). */
    private feeBips;
    /** Quote validity in seconds (default 300). */
    private validitySeconds;
    constructor(signer: QuoteSigner, fpcAddress: AztecAddress, priceProvider: PriceProvider, 
    /** Operator margin in basis points (e.g., 100 = 1%). */
    feeBips: number, 
    /** Quote validity in seconds (default 300). */
    validitySeconds?: number);
    /**
     * Generate a signed quote for a user.
     *
     * @param user - The user's Aztec address
     * @param acceptedAsset - The token address (e.g., USDC)
     * @param fjAmount - Fee juice amount (from gas settings)
     * @returns Signed quote response
     */
    getQuote(user: AztecAddress, acceptedAsset: AztecAddress, fjAmount: bigint): Promise<QuoteResponse>;
}
//# sourceMappingURL=quoteService.d.ts.map