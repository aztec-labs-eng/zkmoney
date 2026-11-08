/**
 * Whether this version's network has proven a checkpoint. Until it has, the upgrade and the zk.money
 * withdrawal wait ("Waiting for network"); the own-wallet route does not. Final once seen.
 */
import { memoryStore, useResource, useStore, type QueryState } from "@obsidion/front-core"
import { useSession } from "../../session/session"
import type { NetworkReady } from "./networkReadiness"

const UNREAD = memoryStore<QueryState<boolean>>({ status: "pending" }).readonly

/** True once the network has proven a checkpoint. */
export function useNetworkReady(): boolean {
  const { wallet, page } = useSession()
  const node = useResource(wallet)?.node as Parameters<NetworkReady>[0] | undefined
  return useStore(node ? page.networkReady(node) : UNREAD, (s) => s.status === "ready" && s.value)
}
