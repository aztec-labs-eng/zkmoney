import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { QuoteSigner, type QuoteParams } from "./quoteSigner.js"

export interface QuoteResponse {
  acceptedAsset: string
  fjAmount: string
  aaPaymentAmount: string
  validUntil: number
  /** Hex-encoded 64-byte Schnorr signature */
  signature: string
}

/**
 * Orchestrates quote generation for FPCMultiAsset.
 *
 * Given a fee juice amount, computes the token payment amount using a
 * configurable exchange rate + operator margin, signs the quote, and
 * returns the response.
 */
export class QuoteService {
  constructor(
    private signer: QuoteSigner,
    private fpcAddress: AztecAddress,
    /** Exchange rate numerator (token per fee juice). */
    private rateNum: bigint,
    /** Exchange rate denominator. */
    private rateDen: bigint,
    /** Operator margin in basis points (e.g., 100 = 1%). */
    private feeBips: number,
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
    // Compute token payment: ceil(fjAmount * rateNum * (10000 + feeBips) / (rateDen * 10000))
    const numerator = fjAmount * this.rateNum * BigInt(10000 + this.feeBips)
    const denominator = this.rateDen * 10000n
    const aaPaymentAmount = (numerator + denominator - 1n) / denominator

    // TODO: check uniswap for usdc/aztec price??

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
