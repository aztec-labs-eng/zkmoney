import { useState, useSyncExternalStore } from "react"
import { useQuery } from "@tanstack/react-query"
import type { AdmissionState, AdmissionStatus } from "../../lib/rewards/constants"
import { fetchAdmission, nextAdmissionRefreshMs } from "../admission"
import { DEV_TOOLS_ENABLED, getQueueStats, subscribeQueueStats } from "../mocks"

const STALE_AFTER_MS = 60_000
const subscribeMockFeed = DEV_TOOLS_ENABLED ? subscribeQueueStats : () => () => {}

export function useAdmission(signedIn: boolean) {
  const [override, setOverride] = useState<AdmissionStatus | null>(null)
  const [refreshInterval] = useState(nextAdmissionRefreshMs)
  const mockFeed = useSyncExternalStore(subscribeMockFeed, getQueueStats)
  const admission = useQuery<AdmissionState | null>({
    queryKey: ["admission"],
    queryFn: ({ signal }) => fetchAdmission(signal),
    enabled: signedIn && override !== "granted",
    staleTime: ({ state }) => (state.data?.status === "granted" ? "static" : STALE_AFTER_MS),
    refetchInterval: ({ state }) =>
      state.data?.status === "granted" ? false : refreshInterval,
    refetchIntervalInBackground: false,
    retry: false,
  })

  const admissionStatus = override ?? admission.data?.status ?? "queued"
  const granted = admissionStatus === "granted"

  const mockPosition = DEV_TOOLS_ENABLED ? mockFeed.position : null
  return {
    admissionStatus,
    queuePosition: granted ? null : admission.data?.queuePosition ?? mockPosition,
    settled: admission.isFetched,
    setAdmissionStatus: setOverride,
  }
}
