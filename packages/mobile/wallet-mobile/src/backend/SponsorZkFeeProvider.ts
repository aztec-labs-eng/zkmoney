/**
 * SponsorZkFeeProvider — Implements SponsorZkProvider for mobile.
 * Extracted from the SponsorZkContext closure to be used with FeeService.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { PXE } from "@aztec/pxe/client/lazy"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { Fieldable } from "@aztec/foundation/serialize"
import type { SponsorZkProvider } from "@obsidion/sdk"
import { SponsorZkService } from "./SponsorZkService"
import { getAppAttestVkey } from "./appAttestCircuit"

export class SponsorZkFeeProvider implements SponsorZkProvider {
  constructor(
    private pxe: PXE,
    private service: SponsorZkService,
  ) {}

  async createPaymentMethod(
    from: AztecAddress,
    fpcAddress: AztecAddress,
    gasSettings: GasSettings,
  ): Promise<FeePaymentMethod | null> {
    try {
      // Get tpkMHash from account's registered keys
      const registeredAccounts = await this.pxe.getRegisteredAccounts()
      const accountInfo = registeredAccounts.find((a: any) => a.address.equals(from))
      if (!accountInfo) {
        console.warn("[SponsorZkFeeProvider] Account not registered, falling back")
        return null
      }

      const tpkM = accountInfo.publicKeys.masterTaggingPublicKey
      const tpkMHash = await poseidon2Hash([
        tpkM.x as unknown as Fieldable,
        tpkM.y as unknown as Fieldable,
      ])

      const certChainVkey = getAppAttestVkey()

      const cachedProofData = await this.service.loadCachedProof()
      if (!cachedProofData) {
        console.warn("[SponsorZkFeeProvider] No cached proof found, falling back")
        return null
      }

      // Compute maxFee with buffer (FPC needs a reasonable fee limit)
      const baseFeeLimit = gasSettings.getFeeLimit().toBigInt()
      const maxFee = baseFeeLimit > 0n ? baseFeeLimit * 200n : undefined
      console.log(`[SponsorZkFeeProvider] gasSettings feeLimit=${baseFeeLimit}, maxFee=${maxFee}`)

      return await this.service.createFeePaymentMethod({
        fpcAddress,
        gasSettings,
        maxFee,
        tpkMHash: tpkMHash as unknown as Fr,
        certChainVkey,
        certChainProof: cachedProofData,
      })
    } catch (err) {
      console.warn("[SponsorZkFeeProvider] Failed:", err)
      return null
    }
  }
}
