/**
 * FeeServiceContext — Wires the FeeService into ObsidionWallet.
 *
 * On real device:  SponsorZk (app attest) → Quote (USDC) fallback
 * On simulator:    Simple SponsorFPC (fee_entrypoint_private) — no attestation needed
 */

import React, { useEffect } from "react"
import { useAztecContext } from "@obsidion/front-core"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ClientFeeService, ContractService, DEFAULT_CONTRACTS } from "@obsidion/sdk"
import { SponsorZkFeeProvider, QuoteFeeProvider, SimulatorFeeProvider } from "../backend"
import { useEnrollment } from "./EnrollmentContext"
import { IS_SIMULATOR } from "../config"

const QUOTE_BACKEND_URL = "https://54ac-80-87-23-82.ngrok-free.app"
// The admin/operator address that receives token payments in the quote flow.
// This is config.operator in the ObsidionFPC contract (derived from ADMIN_SECRET_KEY).
const OPERATOR_ADDRESS = AztecAddress.fromString(
  "0x24091538b6c3e57982dbb39fab0728dffee9338583889a5de55f07e8b61dc846",
)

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
      } else {
        // Real device: SponsorZk (app attest) + Quote fallback
        if (state === "enrolled" && service) {
          feeService.setSponsorZkProvider(new SponsorZkFeeProvider(obsidionWallet.pxe, service))
        }

        const contractService = ContractService.getInstance()
        const acceptedAsset = await contractService.getContractAddress("USDC")
        const fpcAddress = await contractService.getContractAddress("obsidionFPC")

        if (acceptedAsset && fpcAddress) {
          try {
            await obsidionWallet.pxe.registerSender(OPERATOR_ADDRESS)
          } catch (err) {
            console.warn("[FeeServiceContext] Failed to register operator as sender:", err)
          }

          feeService.setQuoteProvider(
            new QuoteFeeProvider(QUOTE_BACKEND_URL, acceptedAsset, OPERATOR_ADDRESS),
          )
        }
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
