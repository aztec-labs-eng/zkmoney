import { AppAttestFeePaymentMethod, logger } from "@obsidion/sdk";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { checkUserRateLimit } from "../appAttest/rateLimiter.js";
import { Fr } from "@aztec/aztec.js/fields";
import { hexToBuffer, normalizeHex } from "../appAttest/hex.js";
/**
 * Default buffer percentage added to gas estimates for sponsor flow.
 * 10% = multiply by 1.1
 */
const DEFAULT_GAS_BUFFER_PERCENT = 10;
/**
 * Returns the current UTC date as a packed YYYYMMDD integer (e.g. 20260318).
 */
export function getUtcDateInt() {
    const now = new Date();
    return now.getUTCFullYear() * 10000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate();
}
/**
 * Unified FPC service for ObsidionFPC — handles both sponsor and quote flows.
 */
export class ObsidionFPCService {
    signer;
    fpcAddress;
    priceProvider;
    feeBips;
    validitySeconds;
    gasBufferPercent;
    operatorAddress;
    constructor(signer, fpcAddress, priceProvider, 
    /** Operator margin in basis points (e.g., 100 = 1%). */
    feeBips, 
    /** Quote validity in seconds (default 300). */
    validitySeconds = 300, 
    /** Gas buffer percentage for sponsor flow (default 10). */
    gasBufferPercent = DEFAULT_GAS_BUFFER_PERCENT, 
    /** Operator address that receives token payments in quote flow. */
    operatorAddress = fpcAddress) {
        this.signer = signer;
        this.fpcAddress = fpcAddress;
        this.priceProvider = priceProvider;
        this.feeBips = feeBips;
        this.validitySeconds = validitySeconds;
        this.gasBufferPercent = gasBufferPercent;
        this.operatorAddress = operatorAddress;
    }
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
    async approveSponsor(userIdHashHex, tpkMHashHex, gasEstimate, date) {
        const normalizedUserIdHashHex = normalizeHex(userIdHashHex);
        const normalizedTpkMHashHex = normalizeHex(tpkMHashHex);
        // Use provided date or compute today's UTC date as YYYYMMDD
        if (date === undefined) {
            date = getUtcDateInt();
        }
        // Get txIndex from rate limiter
        const txIndex = checkUserRateLimit(normalizedUserIdHashHex);
        if (txIndex === null) {
            throw new Error("Daily transaction limit exceeded");
        }
        // Compute maxFee = gasEstimate + buffer
        const maxFee = gasEstimate + (gasEstimate * BigInt(this.gasBufferPercent)) / 100n;
        // Sign the approval
        const userIdHash = Fr.fromBufferReduce(hexToBuffer(normalizedUserIdHashHex));
        const tpkMHash = Fr.fromBufferReduce(hexToBuffer(normalizedTpkMHashHex));
        const signature = await this.signer.signSponsorApproval(date, txIndex, userIdHash, tpkMHash);
        logger.log(`Approved sponsor tx for user ${userIdHashHex}: date=${date}, txIndex=${txIndex}, gasEstimate=${gasEstimate}, gasBufferPercent=${this.gasBufferPercent}, maxFee=${maxFee}`);
        return {
            signature: signature.toString("base64"),
            date,
            txIndex,
            userIdHash: userIdHash.toString(),
            maxFee: maxFee.toString(),
        };
    }
    /**
     * Quote flow: generate a signed quote for a user.
     *
     * @param user - The user's Aztec address
     * @param acceptedAsset - The token address (e.g., USDC)
     * @param fjAmount - Fee juice amount (from gas settings)
     * @returns Signed quote response
     */
    async getQuote(user, acceptedAsset, fjAmount) {
        const { rateNum, rateDen } = await this.priceProvider.getRate();
        // Fee juice has 18 decimals, accepted asset (USDC) has 6 decimals.
        // Scale down by 10^(18-6) = 10^12 to convert fee juice units to token units.
        // TODO: fetch token decimals dynamically instead of hardcoding
        const ACCEPTED_ASSET_DECIMALS = 6n;
        const FEE_JUICE_DECIMALS = 18n;
        const decimalScaling = 10n ** (FEE_JUICE_DECIMALS - ACCEPTED_ASSET_DECIMALS);
        // Compute token payment: ceil(fjAmount * rateNum * (10000 + feeBips) / (rateDen * 10000 * decimalScaling))
        const numerator = fjAmount * rateNum * BigInt(10000 + this.feeBips);
        const denominator = rateDen * 10000n * decimalScaling;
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
    /**
     * Unified fee endpoint: try sponsor if credentials present, fall back to quote
     * on rate-limit exhaustion. Other sponsor errors propagate.
     */
    async getUnifiedFee(request) {
        const hasSponsorCredentials = request.userIdHash && request.tpkMHash && request.gasEstimate;
        if (hasSponsorCredentials) {
            try {
                const userIdHash = (request.userIdHash.startsWith("0x") ? request.userIdHash : `0x${request.userIdHash}`);
                const tpkMHash = (request.tpkMHash.startsWith("0x") ? request.tpkMHash : `0x${request.tpkMHash}`);
                const result = await this.approveSponsor(userIdHash, tpkMHash, BigInt(request.gasEstimate), request.date);
                return {
                    flow: "sponsor",
                    signature: result.signature,
                    date: result.date,
                    txIndex: result.txIndex,
                    userIdHash: result.userIdHash,
                    maxFee: result.maxFee,
                };
            }
            catch (error) {
                if (error.message === "Daily transaction limit exceeded") {
                    logger.log("Sponsor rate limit exceeded, falling back to quote flow");
                }
                else {
                    throw error;
                }
            }
        }
        // Quote fallback (or direct quote if no sponsor credentials)
        const user = AztecAddress.fromString(request.user);
        const acceptedAsset = AztecAddress.fromString(request.acceptedAsset);
        const fjAmount = BigInt(request.fjAmount);
        const quoteResult = await this.getQuote(user, acceptedAsset, fjAmount);
        return {
            flow: "quote",
            acceptedAsset: quoteResult.acceptedAsset,
            fjAmount: quoteResult.fjAmount,
            aaPaymentAmount: quoteResult.aaPaymentAmount,
            validUntil: quoteResult.validUntil,
            signature: quoteResult.signature,
            operatorAddress: this.operatorAddress.toString(),
        };
    }
    /**
     * Convert a SponsorResponse into an AppAttestFeePaymentMethod.
     */
    static sponsorToPaymentMethod(response, fpcAddress, gasSettings) {
        const signatureBytes = Array.from(Buffer.from(response.signature, "base64"));
        const maxFee = BigInt(response.maxFee);
        const userIdHash = Fr.fromHexString(response.userIdHash);
        return new AppAttestFeePaymentMethod(fpcAddress, gasSettings, signatureBytes, response.date, response.txIndex, userIdHash, maxFee);
    }
}
//# sourceMappingURL=ObsidionFPCService.js.map