/**
 * RegistrationResumeMount — side-effect-only driver for the pending tag registration.
 *
 * Runs one resume tick on mount, on AppState → active, and on a foreground poll while a record
 * is open: fast (5s) for the first minute after submission, then slow (45s ± jitter). Status-first
 * inside the tick keeps polling off the rate-limited mutating routes; each tick is single-flight.
 * Stops when the store has no open record and restarts when one appears.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import { PendingRegistrationStore } from "@obsidion/front-core"

import { ASYNC_ONBOARDING_ENABLED } from "../../config"
import { logger } from "@/utils/logger"
import { useOxideRegistrationResume } from "../../hooks/useOxideAccountRegistration"

const FAST_POLL_MS = 5_000
const FAST_POLL_WINDOW_MS = 60_000
const SLOW_POLL_MS = 45_000
const POLL_JITTER_MS = 10_000

export function RegistrationResumeMount(): null {
  const resume = useOxideRegistrationResume()
  const inFlight = useRef(false)

  useEffect(() => {
    if (!ASYNC_ONBOARDING_ENABLED) return

    let disposed = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const tick = async () => {
      // If a tick is already running, still (re)arm the timer so the newest effect instance owns a
      // live schedule — otherwise an effect re-run mid-tick could leave the loop unscheduled.
      if (inFlight.current) {
        schedule()
        return
      }
      inFlight.current = true
      try {
        await resume()
      } catch (err) {
        logger.warn("[RegistrationResumeMount] resume tick failed:", err)
      } finally {
        inFlight.current = false
      }
      schedule()
    }

    const schedule = () => {
      if (disposed) return
      if (timer) clearTimeout(timer)
      const record = PendingRegistrationStore.get().current()
      if (!record) return // onListChanged below restarts the loop when a record appears
      const age = Date.now() - record.startTime
      const base = age < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : SLOW_POLL_MS
      timer = setTimeout(() => void tick(), base + Math.random() * POLL_JITTER_MS)
    }

    void tick()
    const unsubscribe = PendingRegistrationStore.get().onListChanged(() => schedule())
    const appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
      if (status === "active") void tick()
      else if (timer) clearTimeout(timer)
    })

    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      unsubscribe()
      appStateSub.remove()
    }
  }, [resume])

  return null
}
