import {
  derived,
  liveStore,
  memoryStore,
  type QueryEntry,
  type ReadonlyStore,
} from "@obsidion/front-core"
import type { PageBoot } from "./sessionDeps"
import { opensMock } from "./devRoutes"

interface MockBoot {
  /** The pathname the boot last followed. */
  path: string
  generation: number
  boot: QueryEntry<PageBoot>
}

/**
 * The current boot, from `first`. `follow` reads the location and starts a `next` boot when it moved
 * onto another mock.
 */
export function mockBoots(
  first: QueryEntry<PageBoot>,
  next: () => QueryEntry<PageBoot>,
): { current: ReadonlyStore<MockBoot>; follow(): void } {
  const state = memoryStore<MockBoot>({ path: location.pathname, generation: 0, boot: first })
  const follow = () => {
    const held = state.get()
    const to = location.pathname
    if (to === held.path) return
    if (!opensMock(held.path, to)) return state.set({ ...held, path: to })
    // The page is leaving: its journeys stop, and the next page's seed closes its session.
    const last = held.boot.get()
    if (last.status === "ready") last.value.page.leaving.set(true)
    state.set({ path: to, generation: held.generation + 1, boot: next() })
  }
  // Back and forward follow while the boot is read.
  const popped = liveStore(undefined, {
    whileSubscribed: () => {
      addEventListener("popstate", follow)
      return () => removeEventListener("popstate", follow)
    },
  })
  return { current: derived([state.readonly, popped], (boot) => boot), follow }
}
