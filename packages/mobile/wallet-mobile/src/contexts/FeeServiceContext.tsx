/**
 * FeeServiceContext — Wires the FeeService into ObsidionWallet.
 *
 * Two flows:
 *   - SponsorZk (App Attest)                              [enrolled device]
 *   - Simple sponsorFPC (`fee_entrypoint_private`)        [USE_SPONSOR_FPC]
 *
 * `USE_SPONSOR_FPC` is true on the simulator OR when
 * `EXPO_PUBLIC_USE_SPONSOR_FPC=true`. In that mode we skip App Attest
 * enrollment entirely (see EnrollmentContext) and route fee payment
 * through Obsidion's simple sponsorFPC.
 */

import React, { useEffect } from "react"
import { useAztecContext } from "@obsidion/front-core"
import { ClientFeeService, ContractService, DEFAULT_CONTRACTS } from "@obsidion/sdk"
import { SponsorZkFeeProvider, SimulatorFeeProvider } from "../platform"
import { useEnrollment } from "./EnrollmentContext"
import { USE_SPONSOR_FPC } from "../config"
import { logger } from "@obsidion/front-core"

export function FeeServiceProvider({ children }: { children: React.ReactNode }) {
  const { obsidionWallet } = useAztecContext()
  const { state, service } = useEnrollment()

  useEffect(() => {
    if (!obsidionWallet) return

    const setup = async () => {
      const feeService = new ClientFeeService()

      if (USE_SPONSOR_FPC) {
        // Use the simple sponsorFPC (fee_entrypoint_private) — skips
        // App Attest entirely. Auto-enabled on simulator; opt-in on
        // device via EXPO_PUBLIC_USE_SPONSOR_FPC=true.
        const fpcAddress = await ContractService.getInstance().getContractAddress(
          DEFAULT_CONTRACTS.sponsorFPC,
        )
        if (fpcAddress) {
          feeService.setSponsorZkProvider(new SimulatorFeeProvider(fpcAddress))
          logger.log(
            "[FeeService] USE_SPONSOR_FPC mode — using sponsorFPC at",
            fpcAddress.toString(),
          )
        }
      } else if (state === "enrolled" && service) {
        // Real device: SponsorZk via App Attest
        feeService.setSponsorZkProvider(new SponsorZkFeeProvider(obsidionWallet.pxe, service))
      }

      obsidionWallet.setFeeService(feeService)
    }

    setup()

    return () => {
      obsidionWallet.setFeeService(null)
    }
  }, [obsidionWallet, state, service])

  return <>{children}</>
}
