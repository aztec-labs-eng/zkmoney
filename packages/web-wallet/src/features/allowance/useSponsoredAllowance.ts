import { memoryStore, useResource, useStore, type AllowanceSnapshot } from "@obsidion/front-core"
import { useSession } from "../../session/session"

const UNREAD = memoryStore<AllowanceSnapshot>({ status: "loading" }).readonly

/**
 * The session's sponsored-transaction allowance, read again each time a reader opens. An inactive
 * reader starts no read.
 */
export function useSponsoredAllowance(active = true): {
  snapshot: AllowanceSnapshot
  refresh: () => void
} {
  const allowance = useResource(useSession().sponsoredAllowance)
  const snapshot = useStore(active && allowance ? allowance.snapshot : UNREAD)
  return { snapshot, refresh: () => allowance?.refresh() }
}
