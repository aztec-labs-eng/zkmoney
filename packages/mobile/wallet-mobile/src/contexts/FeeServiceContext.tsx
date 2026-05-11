/**
 * FeeServiceContext — Wires the FeeService into ObsidionWallet.
 *
 * On real device:  SponsorZk only (App Attest)
 * On simulator:    Simple SponsorFPC (fee_entrypoint_private) — no attestation needed
 */

import React, { useEffect } from "react"
import { useAztecContext } from "@obsidion/front-core"
import { ClientFeeService, ContractService, DEFAULT_CONTRACTS } from "@obsidion/sdk"
import { SponsorZkFeeProvider, SimulatorFeeProvider } from "../platform"
import { useEnrollment } from "./EnrollmentContext"
import { IS_SIMULATOR } from "../config"

export function FeeServiceProvider({ children }: { children: React.ReactNode }) {
  const { obsidionWallet } = useAztecContext()
  const { state, service } = useEnrollment()

  useEffect(() => {
    if (!obsidionWallet) return

    const setup = async () => {
      const feeService = new ClientFeeService()

      if (IS_SIMULATOR) {
        // Simulator: use simple SponsorFPC (fee_entrypoint_private) — no app attest
        const fpcAddress = await ContractService.getInstance().getContractAddress(
          DEFAULT_CONTRACTS.sponsorFPC,
        )
        if (fpcAddress) {
          feeService.setSponsorZkProvider(new SimulatorFeeProvider(fpcAddress))
          console.log("[FeeService] Simulator mode — using SponsorFPC at", fpcAddress.toString())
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
