import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"

/**
 * Provider for the ZK App Attest sponsor flow (client-side ZK proof).
 * Returns a FeePaymentMethod, or null if unavailable
 * (not enrolled, no cached proof, daily limit exceeded, etc).
 */
export interface SponsorZkProvider {
  createPaymentMethod(
    from: AztecAddress,
    fpcAddress: AztecAddress,
    gasSettings: GasSettings,
  ): Promise<FeePaymentMethod | null>
}

/**
 * Client-side fee service. The wallet supports a single fee path —
 * sponsor-zk via App Attest. If the sponsor-zk provider is unavailable
 * (not enrolled, daily cap exceeded, network error, etc.) tx submission
 * fails with a sponsor-zk-specific error; there is no token-payment
 * fallback.
 */
export class ClientFeeService {
  private sponsorZkProvider: SponsorZkProvider | null = null

  setSponsorZkProvider(provider: SponsorZkProvider | null): void {
    this.sponsorZkProvider = provider
  }

  /**
   * Get the sponsor-zk fee payment method.
   * Throws if no provider is configured or the provider cannot produce
   * a method (App Attest not enrolled, daily cap reached, etc.).
   */
  async getFeePaymentMethod(
    from: AztecAddress,
    fpcAddress: AztecAddress,
    gasSettings: GasSettings,
  ): Promise<FeePaymentMethod> {
    if (!this.sponsorZkProvider) {
      throw new Error("[FeeService] Sponsor-zk provider not configured")
    }

    const method = await this.sponsorZkProvider.createPaymentMethod(
      from,
      fpcAddress,
      gasSettings,
    )
    if (!method) {
      throw new Error(
        "[FeeService] Sponsor-zk unavailable — App Attest enrollment incomplete or daily cap reached",
      )
    }
    return method
  }
}
