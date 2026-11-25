/**
 * Whether this version's network has proven a checkpoint. Until it has, the upgrade and the zk.money
 * withdrawal wait ("Waiting for network"); the own-wallet route does not. Final once seen.
 */
import { UNREAD, serviceStatus, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { networkProven } from "../../cutover/cutoverView"
import type { NetworkReady } from "./networkReadiness"

/** True once the network has proven a checkpoint. */
export function useNetworkReady(
  session: Pick<Session, "wallet"> & { page: { networkReady: NetworkReady } },
): boolean {
  const { wallet, page } = session
  const built = useStore(wallet, serviceStatus) === "ready"
  return useStore(built ? page.networkReady : UNREAD, networkProven)
}
