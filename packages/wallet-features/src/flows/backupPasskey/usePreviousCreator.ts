import { useMemo } from "react"
import {
  memoryStore,
  type PreviousCreator,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { PreviousAccountState } from "./previousAccountWatcher"

/** What a session with no previous account watcher reads. */
const NO_WATCHER: ReadonlyStore<Partial<PreviousAccountState>> = memoryStore({}).readonly

/**
 * The previous account as the creator of its paylinks, once the session found it, and whether the
 * session signs for it.
 */
export function usePreviousCreator(
  session: Pick<Session, "previousAccount">,
): PreviousCreator | undefined {
  const state = session.previousAccount?.state ?? NO_WATCHER
  const address = useStore(state, (s) => s.address)
  const signs = useStore(state, (s) => !!s.signs)
  return useMemo(() => (address ? { address, signs } : undefined), [address, signs])
}
