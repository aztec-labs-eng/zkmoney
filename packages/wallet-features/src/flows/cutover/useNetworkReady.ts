import { useStore } from "@obsidion/front-core/react"
import { networkProven } from "../../cutover/cutoverView"
import type { NetworkReady } from "./networkReadiness"

export function useNetworkReady(session: { page: { networkReady: NetworkReady } }): boolean {
  return useStore(session.page.networkReady, networkProven)
}
