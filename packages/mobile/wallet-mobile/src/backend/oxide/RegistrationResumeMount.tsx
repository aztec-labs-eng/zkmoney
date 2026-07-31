/**
 * RegistrationResumeMount — side-effect-only driver for the pending tag registration.
 *
 * Runs one resume tick on mount, on AppState → active, and on a foreground poll while a record
 * is open: fast (5s) for the first minute after submission, then slow (45s ± jitter). Each tick is
 * single-flight. Stops when the store has no open record and restarts when one appears.
 *
 * A record younger than the grace window is left alone: its own foreground session is still
 * settling the bundle POST, and polling a receipt for an op submitted moments ago buys nothing.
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
const GRACE_MS = FAST_POLL_MS

export function RegistrationResumeMount(): null {
  const resume = useOxideRegistrationResume()
  const inFlight = useRef(false)
  // The account context hands out a fresh `getSecretKey` (and so a fresh `resume`) on every
  // render. Read it through a ref so the poll loop is armed once instead of being torn down and
  // re-ticked on each re-render.
  const resumeRef = useRef(resume)
  resumeRef.current = resume

  useEffect(() => {
    if (!ASYNC_ONBOARDING_ENABLED) return

    let disposed = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const currentRecord = () => {
      try {
        return PendingRegistrationStore.get().current()
      } catch {
        // Store not registered yet (boot ordering) — onListChanged can't fire either, so the
        // mount stays idle until a re-mount.
        return null
      }
    }

    const tick = async () => {
      // If a tick is already running, still (re)arm the timer so the newest effect instance owns a
      // live schedule — otherwise an effect re-run mid-tick could leave the loop unscheduled.
      if (inFlight.current) {
        schedule()
        return
      }
      const record = currentRecord()
      if (record && Date.now() - record.startTime < GRACE_MS) {
        schedule()
        return
      }
      inFlight.current = true
      try {
        await resumeRef.current()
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
      const record = currentRecord()
      if (!record) return // onListChanged below restarts the loop when a record appears
      const age = Date.now() - record.startTime
      const base = age < FAST_POLL_WINDOW_MS ? FAST_POLL_MS : SLOW_POLL_MS
      // The record's own backoff is a floor: a tick that failed against a struggling dependency
      // asks for more room than the age-based cadence would give it.
      const requested = Math.max(base, (record.nextAttemptAt ?? 0) - Date.now())
      timer = setTimeout(() => void tick(), requested + Math.random() * POLL_JITTER_MS)
    }

    void tick()
    let unsubscribe = () => {}
    try {
      unsubscribe = PendingRegistrationStore.get().onListChanged(() => schedule())
    } catch {
      // No store: nothing to follow.
    }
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
  }, [])

  return null
}
