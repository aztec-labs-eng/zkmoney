import { useEffect, useState, useSyncExternalStore } from "react"
import type { AdmissionState, AdmissionStatus } from "../../lib/rewards/constants"
import { fetchAdmission } from "../admission"
import { DEV_TOOLS_ENABLED, getQueueStats, subscribeQueueStats } from "../mocks"

const REFRESH_MS = 30_000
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
    const load = () =>
      void fetchAdmission().then((state) => {
        if (state) setAdmission(state)
        setSettled(true)
      })
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => clearInterval(timer)
  }, [signedIn, granted])

  const mockPosition = DEV_TOOLS_ENABLED ? mockFeed.position : null
  return {
    admissionStatus,
    queuePosition: granted ? null : admission?.queuePosition ?? mockPosition,
    settled,
    setAdmissionStatus: setOverride,
  }
}
