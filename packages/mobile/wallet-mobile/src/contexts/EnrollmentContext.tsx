/**
 * EnrollmentContext — Manages App Attest enrollment state and exposes
 * enrollment triggers + progress to the component tree.
 *
 * Also auto-enrolls in the background whenever an account exists and
 * enrollment isn't complete, with exponential backoff on failure.
 */

import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import { SponsorZkService, type SponsorZkState, type EnrollmentProgress } from "../platform"
import {
  getAppAttestCircuitManifest,
  getAppAttestVkBase64,
} from "../platform/appAttest/appAttestCircuit"
import type { PackagedCircuit } from "../../modules/noir-prover"
import { USE_SPONSOR_FPC } from "../config"
import { decideAutoEnrollAction } from "./autoEnroll"
import { logger } from "@/utils/logger"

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
  const { accountExists, obsidionAccount } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  // Skip the App Attest / ZK Sponsor enrollment when `USE_SPONSOR_FPC`
  // is on (simulator OR `EXPO_PUBLIC_USE_SPONSOR_FPC=true`). The
  // FeeServiceContext picks up the same gate and routes to the simple
  // sponsorFPC path, so there's no enrollment work to do.
  const service = useMemo(() => (USE_SPONSOR_FPC ? null : new SponsorZkService()), [])
  const [state, setState] = useState<SponsorZkState>("idle")
  const [progress, setProgress] = useState<EnrollmentProgress | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Check for interrupted enrollment on mount (skip on simulator)
  useEffect(() => {
    if (!service) return
    service.checkAndRecoverEnrollment().then((wasInterrupted: boolean) => {
      if (wasInterrupted) {
        logger.warn("[EnrollmentContext] Previous enrollment was interrupted")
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
      logger.log("[EnrollmentContext] Enrolling")

      void (async () => {
        try {
          if (!obsidionWallet || !obsidionAccount) {
            throw new Error("EnrollmentContext: account is not ready")
          }

          // Generation seam: v5 PublicKeys only carries the tagging key hash,
          // so v5 accounts re-derive the raw point from the account secret.
          // v4-origin accounts lack getTaggingPublicKey but carry the full
          // point in their CompleteAddress publicKeys — read it directly.
          const acct = obsidionAccount as any
          const taggingPublicKey =
            typeof acct.getTaggingPublicKey === "function"
              ? await acct.getTaggingPublicKey()
              : acct.getCompleteAddress().publicKeys.masterTaggingPublicKey

          service.enrollInBackground(circuitManifest, vk, taggingPublicKey, {
            onProgress: (p) => {
              setProgress(p)
              setState("enrolling")
            },
            onError: (err) => {
              console.error("[EnrollmentContext] enrollment failed:", err.message)
              setError(err.message)
              setState("error")
              setProgress(null)
            },
            onComplete: () => {
              setState("enrolled")
              setProgress(null)
            },
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          console.error("[EnrollmentContext] enrollment start failed:", message)
          setError(message)
          setState("error")
          setProgress(null)
        }
      })()
    },
    [service, obsidionWallet, obsidionAccount],
  )

  // Auto-enroll with exponential backoff retry.
  const attemptRef = useRef(0)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    // ponytail: diagnostic — which gate is closed when enrollment "does nothing".
    console.log(
      `[AutoEnroll] gate: service=${!!service} accountExists=${accountExists} state=${state}`,
    )
    if (!service) return

    const decision = decideAutoEnrollAction({
      accountExists,
      state,
      attempt: attemptRef.current,
    })

    switch (decision.action) {
      case "noop":
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current)
          retryTimerRef.current = null
        }
        break

      case "reset-counter":
        attemptRef.current = 0
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current)
          retryTimerRef.current = null
        }
        break

      case "enroll":
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current)
          retryTimerRef.current = null
        }
        logger.log("[AutoEnroll] starting enrollment")
        try {
          enroll(getAppAttestCircuitManifest(), getAppAttestVkBase64())
        } catch (err) {
          logger.warn("[AutoEnroll] failed to load circuit manifest/vk:", err)
        }
        break

      case "schedule-retry":
        if (retryTimerRef.current) break
        logger.log(
          `[AutoEnroll] error state, retrying in ${decision.delayMs}ms ` +
            `(attempt ${attemptRef.current + 1})`,
        )
        retryTimerRef.current = setTimeout(async () => {
          retryTimerRef.current = null
          attemptRef.current += 1
          // reset() sets state back to "idle", which causes this effect to
          // re-run and hit the "enroll" branch on the next render.
          await reset()
        }, decision.delayMs)
        break
    }
  }, [accountExists, state, service, enroll, reset])

  // Clear any pending retry on unmount.
  useEffect(() => {
    return () => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = null
      }
    }
  }, [])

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
