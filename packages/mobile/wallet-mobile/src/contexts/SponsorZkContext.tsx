/**
 * SponsorZkContext — Provides SponsorZkService instance and enrollment state
 * to the component tree. Handles crash recovery on mount and wires the
 * custom payment method factory into ObsidionWallet.
 */

import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react"
import { useAztecContext, useAccountContext } from "@obsidion/front-core"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { deriveKeys } from "@aztec/stdlib/keys"
import {
  SponsorZkService,
  type SponsorZkState,
  type EnrollmentProgress,
} from "../backend/SponsorZkService"
import { getAppAttestVkey } from "../backend/appAttestCircuit"
import type { PackagedCircuit } from "../../modules/noir-prover"
import { Fieldable } from "@aztec/foundation/serialize"

// // @ts-ignore — Metro JSON import for bypass testing
// import fixtureBypassData from "../backend/fixtureBypass.json"

interface SponsorZkContextValue {
  service: SponsorZkService
  state: SponsorZkState
  isEnrolled: boolean
  isEnrolling: boolean
  progress: EnrollmentProgress | null
  error: string | null
  enroll: (circuitManifest: PackagedCircuit, vk: string) => void
  reset: () => Promise<void>
}

const SponsorZkCtx = createContext<SponsorZkContextValue | null>(null)

export function SponsorZkProvider({ children }: { children: React.ReactNode }) {
  const { obsidionWallet } = useAztecContext()
  const service = useMemo(() => new SponsorZkService(), [])
  const [state, setState] = useState<SponsorZkState>("idle")
  const [progress, setProgress] = useState<EnrollmentProgress | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Check for interrupted enrollment on mount
  useEffect(() => {
    service.checkAndRecoverEnrollment().then((wasInterrupted: boolean) => {
      if (wasInterrupted) {
        console.warn("[SponsorZkContext] Previous enrollment was interrupted")
      }
      setState(service.state)
    })
  }, [service])

  // Wire the custom payment method factory into the wallet when enrolled.
  // This makes all transactions automatically use ZK App Attest when available.
  useEffect(() => {
    if (!obsidionWallet) return

    if (state === "enrolled") {
      obsidionWallet.setCustomPaymentMethodFactory(
        async (from: AztecAddress, fpcAddress: AztecAddress, gasSettings: GasSettings) => {
          try {
            // Get tpkMHash: derive from account's registered keys
            const registeredAccounts = await obsidionWallet.pxe.getRegisteredAccounts()
            const accountInfo = registeredAccounts.find((a: any) => a.address.equals(from))
            if (!accountInfo) {
              console.warn("[SponsorZk] Account not registered, falling back")
              return null
            }

            // The on-chain contract computes tpkMHash = Poseidon2([tpkM.x, tpkM.y], 2)
            // We need to get tpkM from the complete address public keys
            // For now, use the complete address to derive keys
            const completeAddress = accountInfo
            const tpkM = completeAddress.publicKeys.masterTaggingPublicKey
            const tpkMHash = await poseidon2Hash([
              tpkM.x as unknown as Fieldable,
              tpkM.y as unknown as Fieldable,
            ])

            const certChainVkey = getAppAttestVkey()
            // TODO: Load cached certChainProof (500 Fields) from AsyncStorage
            // For now, this is a placeholder — the proof needs to be parsed from
            // the cached hex string into Fr[] when loaded from storage
            const cachedProofData = await service.loadCachedProof()
            if (!cachedProofData) {
              console.warn("[SponsorZk] No cached proof found, falling back")
              return null
            }

            // Compute maxFee with buffer (FPC needs a reasonable fee limit)
            const baseFeeLimit = gasSettings.getFeeLimit().toBigInt()
            const maxFee = baseFeeLimit > 0n ? baseFeeLimit * 200n : undefined
            console.log(`[SponsorZk] gasSettings feeLimit=${baseFeeLimit}, maxFee=${maxFee}`)

            return await service.createFeePaymentMethod({
              fpcAddress,
              gasSettings,
              maxFee,
              tpkMHash: tpkMHash as unknown as Fr,
              certChainVkey,
              certChainProof: cachedProofData,
            })
          } catch (err) {
            console.warn("[SponsorZk] Custom payment method failed, falling back:", err)
            return null
          }
        },
      )
    } else {
      obsidionWallet.setCustomPaymentMethodFactory(null)
    }

    return () => {
      obsidionWallet.setCustomPaymentMethodFactory(null)
    }
  }, [obsidionWallet, state, service])

  const reset = useCallback(async () => {
    await service.reset()
    setState("idle")
    setProgress(null)
    setError(null)
  }, [service])

  const enroll = useCallback(
    (circuitManifest: PackagedCircuit, vk: string) => {
      setError(null)
      service.enrollInBackground(circuitManifest, vk, {
        onProgress: (p) => {
          setProgress(p)
          setState("enrolling")
        },
        onError: (err) => {
          setError(err.message)
          setState("error")
          setProgress(null)
        },
        onComplete: () => {
          setState("enrolled")
          setProgress(null)
        },
      })
    },
    [service],
  )

  const value = useMemo<SponsorZkContextValue>(
    () => ({
      service,
      state,
      isEnrolled: state === "enrolled",
      isEnrolling: state === "enrolling",
      progress,
      error,
      enroll,
      reset,
    }),
    [service, state, progress, error, enroll, reset],
  )

  return <SponsorZkCtx.Provider value={value}>{children}</SponsorZkCtx.Provider>
}

export function useSponsorZk(): SponsorZkContextValue {
  const ctx = useContext(SponsorZkCtx)
  if (!ctx) {
    throw new Error("useSponsorZk must be used within SponsorZkProvider")
  }
  return ctx
}
