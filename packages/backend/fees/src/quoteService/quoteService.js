/**
 * Orchestrates quote generation for QuoteFPC.
 *
 * Given a fee juice amount, computes the token payment amount using a
 * configurable exchange rate + operator margin, signs the quote, and
 * returns the response.
 */
export class QuoteService {
    signer;
    fpcAddress;
    priceProvider;
    feeBips;
    validitySeconds;
    constructor(signer, fpcAddress, priceProvider, 
    /** Operator margin in basis points (e.g., 100 = 1%). */
    feeBips, 
    /** Quote validity in seconds (default 300). */
    validitySeconds = 300) {
        this.signer = signer;
        this.fpcAddress = fpcAddress;
        this.priceProvider = priceProvider;
        this.feeBips = feeBips;
        this.validitySeconds = validitySeconds;
    }
    /**
     * Generate a signed quote for a user.
     *
     * @param user - The user's Aztec address
     * @param acceptedAsset - The token address (e.g., USDC)
     * @param fjAmount - Fee juice amount (from gas settings)
     * @returns Signed quote response
     */
    async getQuote(user, acceptedAsset, fjAmount) {
        const { rateNum, rateDen } = await this.priceProvider.getRate();
        // Compute token payment: ceil(fjAmount * rateNum * (10000 + feeBips) / (rateDen * 10000))
        const numerator = fjAmount * rateNum * BigInt(10000 + this.feeBips);
        const denominator = rateDen * 10000n;
        const aaPaymentAmount = (numerator + denominator - 1n) / denominator;
        const validUntil = BigInt(Math.floor(Date.now() / 1000)) + BigInt(this.validitySeconds);
        const params = {
            fpcAddress: this.fpcAddress,
            acceptedAsset,
            fjFeeAmount: fjAmount,
            aaPaymentAmount,
            validUntil,
            userAddress: user,
        };
        const signature = await this.signer.signQuote(params);
        return {
            acceptedAsset: acceptedAsset.toString(),
            fjAmount: fjAmount.toString(),
            aaPaymentAmount: aaPaymentAmount.toString(),
            validUntil: Number(validUntil),
            signature: signature.toString("hex"),
        };
    }
}
//# sourceMappingURL=quoteService.js.map