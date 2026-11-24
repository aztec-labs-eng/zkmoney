import {
  memoryStore,
  type AllowanceSnapshot,
  type Session,
  type SponsoredAllowance,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useState } from "react"

/**
 * The session's sponsored-transaction allowance, read again when a first reader opens. An inactive
 * reader starts no read.
 */
export function useSponsoredAllowance(
  { sponsoredAllowance: allowance }: Pick<Session, "sponsoredAllowance">,
  active = true,
): {
  snapshot: AllowanceSnapshot
  refresh: () => void
} {
  const [unread] = useState(() => memoryStore<AllowanceSnapshot>({ status: "loading" }).readonly)
  const snapshot = useStore(active && allowance ? allowance.snapshot : unread)
  return { snapshot, refresh: () => allowance?.refresh() }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    sponsoredAllowance: SponsoredAllowance | null
  }
}
