import { useEffect, useState, useSyncExternalStore } from "react"
import type { AdmissionState, AdmissionStatus } from "../../lib/rewards/constants"
import { fetchAdmission, nextAdmissionRefreshMs } from "../admission"
import { DEV_TOOLS_ENABLED, getQueueStats, subscribeQueueStats } from "../mocks"

const STALE_AFTER_MS = 60_000
const subscribeMockFeed = DEV_TOOLS_ENABLED ? subscribeQueueStats : () => () => {}

export function useAdmission(signedIn: boolean) {
  const [admission, setAdmission] = useState<AdmissionState | null>(null)
  const [settled, setSettled] = useState(false)
  const [override, setOverride] = useState<AdmissionStatus | null>(null)
  const mockFeed = useSyncExternalStore(subscribeMockFeed, getQueueStats)

  const admissionStatus = override ?? admission?.status ?? "queued"
  const granted = admissionStatus === "granted"

  useEffect(() => {
    if (!signedIn || granted) return

    let cancelled = false
    let loading = false
    let lastAttemptAt = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const abortController = new AbortController()

    const clearTimer = () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
    }

    const schedule = () => {
      clearTimer()
      if (document.visibilityState !== "visible") return
      timer = setTimeout(load, nextAdmissionRefreshMs())
    }

    const load = async () => {
      if (cancelled || loading) return
      loading = true
      lastAttemptAt = Date.now()
      try {
        const state = await fetchAdmission(abortController.signal)
        if (cancelled) return
        if (state) setAdmission(state)
        setSettled(true)
      } finally {
        loading = false
        if (!cancelled) schedule()
      }
    }

    const refreshIfStale = () => {
      if (document.visibilityState !== "visible") return
      if (Date.now() - lastAttemptAt >= STALE_AFTER_MS) {
        clearTimer()
        void load()
      } else if (timer === undefined) {
        schedule()
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshIfStale()
      else clearTimer()
    }

    window.addEventListener("focus", refreshIfStale)
    document.addEventListener("visibilitychange", handleVisibilityChange)
    void load()

    return () => {
      cancelled = true
      clearTimer()
      abortController.abort()
      window.removeEventListener("focus", refreshIfStale)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [signedIn, granted])

  const mockPosition = DEV_TOOLS_ENABLED ? mockFeed.position : null
  return {
    admissionStatus,
    queuePosition: granted ? null : admission?.queuePosition ?? mockPosition,
    settled,
    setAdmissionStatus: setOverride,
  }
}
