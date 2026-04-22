import { FeePaymentMethod } from "@aztec/aztec.js/fee";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { GasSettings } from "@aztec/stdlib/gas";
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet";
/**
 * Provider for the ZK App Attest sponsor flow (client-side ZK proof).
 * Returns a FeePaymentMethod, or null if unavailable
 * (not enrolled, no cached proof, daily limit exceeded, etc).
 */
export interface SponsorZkProvider {
    createPaymentMethod(from: AztecAddress, fpcAddress: AztecAddress, gasSettings: GasSettings): Promise<FeePaymentMethod | null>;
}
/**
 * Provider for the quote-based fallback flow.
 * Fetches a signed quote from the backend and returns a QuoteFPCFeePaymentMethod.
 * Returns null if the quote cannot be obtained.
 */
export interface QuoteProvider {
    createPaymentMethod(from: AztecAddress, fpcAddress: AztecAddress, wallet: BaseWallet, gasSettings: GasSettings): Promise<FeePaymentMethod | null>;
}
/**
 * Client-side fee service that decides which fee payment method to use.
 * Mirrors the backend MergeFPCService pattern:
 *   1. Try SponsorZk (default, up to 20 tx/day)
 *   2. Fall back to Quote (token payment via fee_entrypoint_quote)
 */
export declare class ClientFeeService {
    private sponsorZkProvider;
    private quoteProvider;
    setSponsorZkProvider(provider: SponsorZkProvider | null): void;
    setQuoteProvider(provider: QuoteProvider | null): void;
    /**
     * Get the best available fee payment method.
     * Tries sponsor ZK first; if it returns null (not enrolled, rate limited, etc),
     * falls back to the quote provider.
     */
    getFeePaymentMethod(from: AztecAddress, fpcAddress: AztecAddress, wallet: BaseWallet, gasSettings: GasSettings): Promise<FeePaymentMethod>;
}
//# sourceMappingURL=ClientFeeService.d.ts.map