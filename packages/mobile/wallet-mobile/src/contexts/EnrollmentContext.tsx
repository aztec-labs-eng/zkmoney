/**
 * EnrollmentContext — Manages App Attest enrollment state and exposes
 * enrollment triggers + progress to the component tree.
 */

import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from "react"
import { SponsorZkService, type SponsorZkState, type EnrollmentProgress } from "../backend"
import type { PackagedCircuit } from "../../modules/noir-prover"
import { IS_SIMULATOR } from "../config"

export interface EnrollmentContextValue {
  service: SponsorZkService | null
  state: SponsorZkState
  isEnrolled: boolean
  isEnrolling: boolean
  progress: EnrollmentProgress | null
  error: string | null
  enroll: (circuitManifest: PackagedCircuit, vk: string) => void
  reset: () => Promise<void>
}

const EnrollmentCtx = createContext<EnrollmentContextValue | null>(null)

export function EnrollmentProvider({ children }: { children: React.ReactNode }) {
  const service = useMemo(() => (IS_SIMULATOR ? null : new SponsorZkService()), [])
  const [state, setState] = useState<SponsorZkState>(IS_SIMULATOR ? "idle" : "idle")
  const [progress, setProgress] = useState<EnrollmentProgress | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Check for interrupted enrollment on mount (skip on simulator)
  useEffect(() => {
    if (!service) return
    service.checkAndRecoverEnrollment().then((wasInterrupted: boolean) => {
      if (wasInterrupted) {
        console.warn("[EnrollmentContext] Previous enrollment was interrupted")
      }
      setState(service.state)
    })
  }, [service])

  const reset = useCallback(async () => {
    await service?.reset()
    setState("idle")
    setProgress(null)
    setError(null)
  }, [service])

  const enroll = useCallback(
    (circuitManifest: PackagedCircuit, vk: string) => {
      if (!service) return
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

  const value = useMemo<EnrollmentContextValue>(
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

  return <EnrollmentCtx.Provider value={value}>{children}</EnrollmentCtx.Provider>
}

export function useEnrollment(): EnrollmentContextValue {
  const ctx = useContext(EnrollmentCtx)
  if (!ctx) {
    throw new Error("useEnrollment must be used within EnrollmentProvider")
  }
  return ctx
}
