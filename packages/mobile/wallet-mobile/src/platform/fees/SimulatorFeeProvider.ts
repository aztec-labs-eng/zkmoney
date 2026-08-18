/**
 * Simple fee provider for simulator builds where App Attest is unavailable.
 * Uses fee_entrypoint_private on the custom SponsorFPC contract — no enrollment,
 * no token balance, no attestation required.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ObsidionFeeJuicePaymentMethod, type SponsorZkProvider } from "@obsidion/sdk"

export class SimulatorFeeProvider implements SponsorZkProvider {
  constructor(private fpcAddress: AztecAddress) {}

  async createPaymentMethod(
    _from: AztecAddress,
    _fpcAddress: AztecAddress,
    gasSettings: GasSettings,
  ): Promise<FeePaymentMethod | null> {
    return new ObsidionFeeJuicePaymentMethod(this.fpcAddress, gasSettings)
  }
}
