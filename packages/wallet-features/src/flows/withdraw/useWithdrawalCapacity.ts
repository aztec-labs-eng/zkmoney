import { UNREAD, type QueryEntry, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/**
 * How many messages one sponsored withdrawal of the account carries. Undefined until it is read, for
 * a visitor, and while its last read failed.
 */
export function useWithdrawalCapacity({
  withdrawalCapacity,
}: Pick<Session, "withdrawalCapacity">): number | undefined {
  return useStore(withdrawalCapacity ?? UNREAD, (s) =>
    s.status === "ready" && s.error === undefined ? s.value : undefined,
  )
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    withdrawalCapacity: QueryEntry<number> | null
  }
}
