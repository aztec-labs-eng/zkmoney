import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { PriceProvider } from "../quoteService/priceProvider.js"
import { ObsidionSigner, type QuoteParams } from "./ObsidionSigner.js"

export interface QuoteResponse {
  acceptedAsset: string
  fjAmount: string
  aaPaymentAmount: string
  validUntil: number
  /** Hex-encoded 64-byte Schnorr signature */
  signature: string
}

/**
 * Quote service for ObsidionFPC.
 */
export class ObsidionFPCService {
  constructor(
    private signer: ObsidionSigner,
    private fpcAddress: AztecAddress,
    private priceProvider: PriceProvider,
    /** Operator margin in basis points (e.g., 100 = 1%). */
    private feeBips: number,
    private gasBufferPercent: number,
    /** Quote validity in seconds (default 300). */
    private validitySeconds: number = 300,
  ) {}

  /**
   * Generate a signed quote for a user.
   *
   * @param user - The user's Aztec address
   * @param acceptedAsset - The token address (e.g., USDC)
   * @param fjAmount - Fee juice amount (from gas settings)
   * @returns Signed quote response
   */
  async getQuote(
    user: AztecAddress,
    acceptedAsset: AztecAddress,
    fjAmount: bigint,
  ): Promise<QuoteResponse> {
    const { rateNum, rateDen } = await this.priceProvider.getRate()

    // Fee juice has 18 decimals, accepted asset (USDC) has 6 decimals.
    // Scale down by 10^(18-6) = 10^12 to convert fee juice units to token units.
    const ACCEPTED_ASSET_DECIMALS = 6n
    const FEE_JUICE_DECIMALS = 18n
    const decimalScaling = 10n ** (FEE_JUICE_DECIMALS - ACCEPTED_ASSET_DECIMALS)

    // Compute token payment: ceil(fjAmount * rateNum * (10000 + feeBips) / (rateDen * 10000 * decimalScaling))
    const numerator = fjAmount * rateNum * BigInt(10000 + this.feeBips)
    const denominator = rateDen * 10000n * decimalScaling

    const aaPaymentAmount = (numerator + denominator - 1n) / denominator

    const validUntil = BigInt(Math.floor(Date.now() / 1000)) + BigInt(this.validitySeconds)

    const params: QuoteParams = {
      fpcAddress: this.fpcAddress,
      acceptedAsset,
      fjFeeAmount: fjAmount,
      aaPaymentAmount,
      validUntil,
      userAddress: user,
    }

    const signature = await this.signer.signQuote(params)

    return {
      acceptedAsset: acceptedAsset.toString(),
      fjAmount: fjAmount.toString(),
      aaPaymentAmount: aaPaymentAmount.toString(),
      validUntil: Number(validUntil),
      signature: signature.toString("hex"),
    }
  }
}
