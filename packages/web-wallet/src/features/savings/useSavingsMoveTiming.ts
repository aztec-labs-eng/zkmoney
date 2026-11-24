import {
  memoryStore,
  type QueryState,
  type SavingsMoveTiming,
  serviceStatus,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"

const UNREAD = memoryStore<QueryState<SavingsMoveTiming>>({
  status: "pending",
  refreshing: false,
}).readonly

/** The shared timing once the wallet is up; undefined while it loads or where a read failed. */
export function useSavingsMoveTiming(): SavingsMoveTiming | undefined {
  const { page, wallet } = useSession()
  const up = useStore(wallet, serviceStatus) === "ready"
  const timing = useStore(up ? page.savingsMoveTiming() : UNREAD)
  return timing.status === "ready" ? timing.value : undefined
}
