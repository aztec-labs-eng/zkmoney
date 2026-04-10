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
  "0x0827e1c11d75d31bcc3bd290573a496516a527a1ca8313f05c32340f9a64d2ff",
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
            // Register the deploy admin as sender
            const adminAddr = await contractService.getContractAddress("adminAccount")
            if (adminAddr) {
              await obsidionWallet.pxe.registerSender(adminAddr)
              console.log("[FeeServiceContext] Registered deploy admin as sender:", adminAddr.toString().slice(0, 10) + "...")
            }
            // Register the bridge-relayer's admin as sender so incoming
            // claim_private notes (L1→L2 deposits) are discoverable by the mobile PXE.
            // The relayer saves its admin to the registry under `relayerAdmin[network]`.
            try {
              const registryUrl = process.env.ADDRESS_REGISTRY_URL || "http://localhost:8082"
              const res = await fetch(registryUrl)
              if (res.ok) {
                const registry = await res.json()
                const network = process.env.EXPO_PUBLIC_NETWORK || "sandbox"
                const relayerAdmin = registry?.relayerAdmin?.[network]
                if (relayerAdmin) {
                  await obsidionWallet.pxe.registerSender(AztecAddress.fromString(relayerAdmin))
                  console.log("[FeeServiceContext] Registered relayer admin as sender:", relayerAdmin.slice(0, 10) + "...")
                }
              }
            } catch (relayerErr) {
              console.warn("[FeeServiceContext] Could not register relayer admin:", relayerErr)
            }
          } catch (err) {
            console.warn("[FeeServiceContext] Failed to register sender:", err)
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
