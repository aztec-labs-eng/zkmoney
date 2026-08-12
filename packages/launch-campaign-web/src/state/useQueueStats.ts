import { useSyncExternalStore } from "react"
import { getQueueStats, subscribeQueueStats } from "../mocks"

/** Live queue stats; re-renders as the mock feed drifts. */
export function useQueueStats() {
  return useSyncExternalStore(subscribeQueueStats, getQueueStats)
}
