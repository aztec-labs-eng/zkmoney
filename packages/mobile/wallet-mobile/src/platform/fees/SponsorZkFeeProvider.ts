/**
 * SponsorZkFeeProvider — Implements SponsorZkProvider for mobile.
 * Extracted from the SponsorZkContext closure to be used with FeeService.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { PXE } from "@aztec/pxe/client/lazy"
import type { SponsorZkProvider } from "@obsidion/sdk"
import { SponsorZkService } from "./SponsorZkService"
import { logger } from "@/utils/logger"

export class SponsorZkFeeProvider implements SponsorZkProvider {
  constructor(private pxe: PXE, private service: SponsorZkService) {}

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
        logger.warn("[SponsorZkFeeProvider] Account not registered, falling back")
        return null
      }

      // The app-attest circuit exposes tpk_m_hash as publicInputs[3], hashed per the selected
      // generation's convention (v4: plain Poseidon2; v5: DOM_SEP__SINGLE_PUBLIC_KEY_HASH). Use the
      // cached proof's value so the FPC arg stays consistent with the proof; the per-account
      // cross-check went away with the raw point (single enrolled account per device).
      const cached = await this.service.loadCachedProof()
      if (!cached) {
        logger.warn("[SponsorZkFeeProvider] No cached proof found, falling back")
        return null
      }

      const tpkMHash = cached.publicInputs[3]!
      return await this.service.createFeePaymentMethod({
        fpcAddress,
        gasSettings,
        tpkMHash,
        certChainVkey: cached.vkeyFields,
        certChainProof: cached.proofFields,
        certChainPublicInputs: cached.publicInputs,
      })
    } catch (err) {
      logger.warn("[SponsorZkFeeProvider] Failed:", err)
      return null
    }
  }
}
