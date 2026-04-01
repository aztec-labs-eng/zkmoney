/**
 * QuoteFeeProvider — Implements QuoteProvider for mobile.
 * Calls the backend quote endpoint and constructs a QuoteFPCFeePaymentMethod.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import { QuoteFPCFeePaymentMethod, type QuoteProvider } from "@obsidion/sdk"

interface QuoteApiResponse {
  acceptedAsset: string
  fjAmount: string
  aaPaymentAmount: string
  validUntil: number
  signature: string
}

export class QuoteFeeProvider implements QuoteProvider {
  constructor(
    private backendUrl: string,
    private acceptedAsset: AztecAddress,
    private operatorAddress: AztecAddress,
  ) {}

  async createPaymentMethod(
    from: AztecAddress,
    fpcAddress: AztecAddress,
    wallet: BaseWallet,
    gasSettings: GasSettings,
  ): Promise<FeePaymentMethod | null> {
    try {
      const fjAmount = gasSettings.getFeeLimit().toBigInt().toString()

      const url =
        `${this.backendUrl}/fees/api/fpc/quote` +
        `?user=${from.toString()}` +
        `&accepted_asset=${this.acceptedAsset.toString()}` +
        `&fj_amount=${fjAmount}`

      console.log(`[QuoteFeeProvider] Fetching quote from ${url}`)
      const response = await fetch(url)

      if (!response.ok) {
        console.warn(`[QuoteFeeProvider] Backend returned ${response.status}`)
        return null
      }

      const data: QuoteApiResponse = await response.json()

      const sigBytes = Array.from(Buffer.from(data.signature, "hex"))

      console.log(`[QuoteFeeProvider] Quote received:`)
      console.log(`  fjAmount: ${data.fjAmount}`)
      console.log(`  aaPaymentAmount: ${data.aaPaymentAmount} (token units to pay)`)
      console.log(`  validUntil: ${data.validUntil}`)
      console.log(`  acceptedAsset: ${data.acceptedAsset}`)

      return new QuoteFPCFeePaymentMethod(
        fpcAddress,
        this.operatorAddress,
        this.acceptedAsset,
        from,
        wallet,
        gasSettings,
        BigInt(data.aaPaymentAmount),
        BigInt(data.validUntil),
        sigBytes,
      )
    } catch (err) {
      console.warn("[QuoteFeeProvider] Failed:", err)
      return null
    }
  }
}
