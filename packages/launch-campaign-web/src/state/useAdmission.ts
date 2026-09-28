import { useCallback, useState, useSyncExternalStore } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { AdmissionPoll, AdmissionStatus } from "../../lib/rewards/constants"
import { ADMISSION_QUERY_KEY, fetchAdmission, nextAdmissionRefreshMs } from "../admission"
import { DEV_TOOLS_ENABLED, getQueueStats, subscribeQueueStats } from "../mocks"
import { postRewardAction } from "../rewards"

const STALE_AFTER_MS = 60_000
const subscribeMockFeed = DEV_TOOLS_ENABLED ? subscribeQueueStats : () => () => {}

export function useAdmission(signedIn: boolean) {
  const [override, setOverride] = useState<AdmissionStatus | null>(null)
  const [refreshInterval] = useState(nextAdmissionRefreshMs)
  const mockFeed = useSyncExternalStore(subscribeMockFeed, getQueueStats)
  const admission = useQuery<AdmissionPoll | null>({
    queryKey: ADMISSION_QUERY_KEY,
    queryFn: ({ signal }) => fetchAdmission(signal),
    enabled: signedIn && override !== "granted",
    staleTime: ({ state }) => (state.data?.status === "granted" ? "static" : STALE_AFTER_MS),
    refetchInterval: ({ state }) => (state.data?.status === "granted" ? false : refreshInterval),
    refetchIntervalInBackground: false,
    retry: false,
  })

  const admissionStatus = override ?? admission.data?.status ?? "queued"
  const granted = admissionStatus === "granted"

  const mockPosition = DEV_TOOLS_ENABLED ? mockFeed.position : null
  return {
    admissionStatus,
    queuePosition: granted ? null : admission.data?.queuePosition ?? mockPosition,
    /** Invited friends who reserved a tag, per the last poll; null before it answers. */
    friendsReserved: admission.data?.friendsReserved ?? null,
    settled: admission.isFetched,
    setAdmissionStatus: setOverride,
  }
}

/** Queue position for screens mounted before the app user exists (Register's reserved card: the
 * reserve flow signs the user in server-side while useApp().user is still null). Shares the
 * admission query, so the position it fetches primes the app-level useAdmission after join. */
export function useAdmissionPeek(enabled: boolean): number | null {
  const mockFeed = useSyncExternalStore(subscribeMockFeed, getQueueStats)
  const admission = useQuery<AdmissionPoll | null>({
    queryKey: ADMISSION_QUERY_KEY,
    queryFn: ({ signal }) => fetchAdmission(signal),
    enabled,
    retry: false,
  })
  const mockPosition = DEV_TOOLS_ENABLED ? mockFeed.position : null
  return admission.data?.queuePosition ?? mockPosition
}

export function useInvalidateAdmission() {
  const queryClient = useQueryClient()
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: ADMISSION_QUERY_KEY }),
    [queryClient],
  )
}

export function usePostRewardAction() {
  const invalidateAdmission = useInvalidateAdmission()
  return useMutation({
    mutationFn: postRewardAction,
    onSuccess: invalidateAdmission,
    retry: false,
  })
}
