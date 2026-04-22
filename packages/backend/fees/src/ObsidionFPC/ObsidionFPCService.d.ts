import { AppAttestFeePaymentMethod } from "@obsidion/sdk";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import type { PriceProvider } from "../quoteService/priceProvider.js";
import { ObsidionSigner } from "./ObsidionSigner.js";
import type { SponsorResponse, UnifiedFeeRequest, UnifiedFeeResponse } from "./types.js";
import type { QuoteResponse } from "../quoteService/quoteService.js";
import { GasSettings } from "@aztec/stdlib/gas";
/**
 * Returns the current UTC date as a packed YYYYMMDD integer (e.g. 20260318).
 */
export declare function getUtcDateInt(): number;
/**
 * Unified FPC service for ObsidionFPC — handles both sponsor and quote flows.
 */
export declare class ObsidionFPCService {
    private signer;
    private fpcAddress;
    private priceProvider;
    /** Operator margin in basis points (e.g., 100 = 1%). */
    private feeBips;
    /** Quote validity in seconds (default 300). */
    private validitySeconds;
    /** Gas buffer percentage for sponsor flow (default 10). */
    private gasBufferPercent;
    /** Operator address that receives token payments in quote flow. */
    private operatorAddress;
    constructor(signer: ObsidionSigner, fpcAddress: AztecAddress, priceProvider: PriceProvider, 
    /** Operator margin in basis points (e.g., 100 = 1%). */
    feeBips: number, 
    /** Quote validity in seconds (default 300). */
    validitySeconds?: number, 
    /** Gas buffer percentage for sponsor flow (default 10). */
    gasBufferPercent?: number, 
    /** Operator address that receives token payments in quote flow. */
    operatorAddress?: AztecAddress);
    /**
     * Sponsor flow: approve a transaction for an enrolled user.
     *
     * Flow:
     * 1. Look up enrollment from L1
     * 2. Verify P256 signature over (userIdHash || tpkMHash || date || txIndex)
     * 3. Check rate limit
     * 4. Compute maxFee from gasEstimate + buffer
     * 5. Schnorr-sign the approval
     */
    approveSponsor(userIdHashHex: `0x${string}`, tpkMHashHex: `0x${string}`, gasEstimate: bigint, date?: number): Promise<SponsorResponse>;
    /**
     * Quote flow: generate a signed quote for a user.
     *
     * @param user - The user's Aztec address
     * @param acceptedAsset - The token address (e.g., USDC)
     * @param fjAmount - Fee juice amount (from gas settings)
     * @returns Signed quote response
     */
    getQuote(user: AztecAddress, acceptedAsset: AztecAddress, fjAmount: bigint): Promise<QuoteResponse>;
    /**
     * Unified fee endpoint: try sponsor if credentials present, fall back to quote
     * on rate-limit exhaustion. Other sponsor errors propagate.
     */
    getUnifiedFee(request: UnifiedFeeRequest): Promise<UnifiedFeeResponse>;
    /**
     * Convert a SponsorResponse into an AppAttestFeePaymentMethod.
     */
    static sponsorToPaymentMethod(response: SponsorResponse, fpcAddress: AztecAddress, gasSettings: GasSettings): AppAttestFeePaymentMethod;
}
//# sourceMappingURL=ObsidionFPCService.d.ts.map