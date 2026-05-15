import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeeUnavailableError } from "../obsidion/FeeUnavailableError.js"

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
 * fails with a typed `FeeUnavailableError`; there is no token-payment
 * fallback.
 */
export class ClientFeeService {
  private sponsorZkProvider: SponsorZkProvider | null = null

  setSponsorZkProvider(provider: SponsorZkProvider | null): void {
    this.sponsorZkProvider = provider
  }

  /**
   * Get the sponsor-zk fee payment method.
   *
   * Throws `FeeUnavailableError`:
   *   - `reason: "feeService-not-configured"` if no provider is set.
   *   - `reason: "sponsor-zk-unavailable"` if the provider returned null (declined)
   *     or threw internally. `cause` is preserved only when the provider throws —
   *     when it returns null, the provider has already swallowed its internal
   *     error (today's `SponsorZkFeeProvider` behavior).
   */
  async getFeePaymentMethod(
    from: AztecAddress,
    fpcAddress: AztecAddress,
    gasSettings: GasSettings,
  ): Promise<FeePaymentMethod> {
    if (!this.sponsorZkProvider) {
      throw new FeeUnavailableError("feeService-not-configured")
    }

    let method: FeePaymentMethod | null
    try {
      method = await this.sponsorZkProvider.createPaymentMethod(from, fpcAddress, gasSettings)
    } catch (err) {
      throw new FeeUnavailableError("sponsor-zk-unavailable", { cause: err })
    }

    if (!method) {
      throw new FeeUnavailableError("sponsor-zk-unavailable")
    }
    return method
  }
}
