/**
 * Whether this version's network has proven a checkpoint. Until it has, the upgrade and the zk.money
 * withdrawal wait ("Waiting for network"); the own-wallet route does not. Final once seen.
 */
import { useStore } from "@obsidion/front-core/react"
import { networkProven } from "../../cutover/cutoverView"
import type { NetworkReady } from "./networkReadiness"

/** True once the network has proven a checkpoint. */
export function useNetworkReady(session: { page: { networkReady: NetworkReady } }): boolean {
  return useStore(session.page.networkReady, networkProven)
}
