/**
 * Client-side fee service that decides which fee payment method to use.
 * Mirrors the backend MergeFPCService pattern:
 *   1. Try SponsorZk (default, up to 20 tx/day)
 *   2. Fall back to Quote (token payment via fee_entrypoint_quote)
 */
export class ClientFeeService {
    sponsorZkProvider = null;
    quoteProvider = null;
    setSponsorZkProvider(provider) {
        this.sponsorZkProvider = provider;
    }
    setQuoteProvider(provider) {
        this.quoteProvider = provider;
    }
    /**
     * Get the best available fee payment method.
     * Tries sponsor ZK first; if it returns null (not enrolled, rate limited, etc),
     * falls back to the quote provider.
     */
    async getFeePaymentMethod(from, fpcAddress, wallet, gasSettings) {
        // TODO: Re-enable once app attest is working
        // 1. Try sponsor ZK (free, up to 20 tx/day)
        if (this.sponsorZkProvider) {
            try {
                const method = await this.sponsorZkProvider.createPaymentMethod(from, fpcAddress, gasSettings);
                if (method) {
                    return method;
                }
                console.log("[FeeService] SponsorZk returned null, trying quote fallback");
            }
            catch (err) {
                console.warn("[FeeService] SponsorZk failed, trying quote fallback:", err);
            }
        }
        // 2. Quote (token payment)
        if (this.quoteProvider) {
            try {
                const method = await this.quoteProvider.createPaymentMethod(from, fpcAddress, wallet, gasSettings);
                if (method) {
                    console.log("[FeeService] Using Quote payment method");
                    return method;
                }
                console.log("[FeeService] Quote returned null");
            }
            catch (err) {
                console.warn("[FeeService] Quote failed:", err);
            }
        }
        throw new Error("[FeeService] No fee payment method available. " +
            "SponsorZk and Quote providers both failed or are not configured.");
    }
}
//# sourceMappingURL=ClientFeeService.js.map