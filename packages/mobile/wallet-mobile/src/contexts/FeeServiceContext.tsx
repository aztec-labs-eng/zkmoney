/**
 * FeeServiceContext — Wires the FeeService (SponsorZk → Quote fallback)
 * into ObsidionWallet. Reacts to enrollment state changes.
 */

import React, { useEffect } from "react"
import { useAztecContext } from "@obsidion/front-core"
import { ClientFeeService, ContractService } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsorZkFeeProvider } from "../backend/SponsorZkFeeProvider"
import { QuoteFeeProvider } from "../backend/QuoteFeeProvider"
import { useEnrollment } from "./EnrollmentContext"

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

      if (state === "enrolled") {
        feeService.setSponsorZkProvider(new SponsorZkFeeProvider(obsidionWallet.pxe, service))
      }

      // Wire QuoteFeeProvider as fallback
      const contractService = ContractService.getInstance()
      const acceptedAsset = await contractService.getContractAddress("USDC")
      const fpcAddress = await contractService.getContractAddress("obsidionFPC")

      if (acceptedAsset && fpcAddress) {
        // Register the operator as a sender so PXE can handle
        // the private token transfer note delivery in the quote flow.
        // The operator is config.operator in the contract (admin who deployed the FPC),
        // NOT the FPC contract address itself.
        try {
          await obsidionWallet.pxe.registerSender(OPERATOR_ADDRESS)
          console.log(
            "[FeeServiceContext] Registered operator as sender:",
            OPERATOR_ADDRESS.toString().slice(0, 10),
          )
        } catch (err) {
          console.warn("[FeeServiceContext] Failed to register operator as sender:", err)
        }

        feeService.setQuoteProvider(
          new QuoteFeeProvider(QUOTE_BACKEND_URL, acceptedAsset, OPERATOR_ADDRESS),
        )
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
