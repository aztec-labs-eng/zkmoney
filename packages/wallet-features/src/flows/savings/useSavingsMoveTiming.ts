import {
  memoryStore,
  type QueryState,
  type SavingsMoveTiming,
  serviceStatus,
} from "@obsidion/front-core/headless"
import { useSession, useStore } from "@obsidion/front-core/react"
import { useState } from "react"

/** The shared timing once the wallet is up; undefined while it loads or where a read failed. */
export function useSavingsMoveTiming(): SavingsMoveTiming | undefined {
  const { page, wallet } = useSession()
  const [unread] = useState(
    () =>
      memoryStore<QueryState<SavingsMoveTiming>>({ status: "pending", refreshing: false }).readonly,
  )
  const up = useStore(wallet, serviceStatus) === "ready"
  const timing = useStore(up ? page.savingsMoveTiming() : unread)
  return timing.status === "ready" ? timing.value : undefined
}
