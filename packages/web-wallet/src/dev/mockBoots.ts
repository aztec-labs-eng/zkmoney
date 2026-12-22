import {
  derived,
  liveStore,
  memoryStore,
  type QueryEntry,
  type ReadonlyStore,
} from "@obsidion/front-core"
import type { Page, PageBoot } from "../app/sessionDeps"
import { devMockRoute } from "../app/devRoutes"
import { stopSession } from "../session/currentSession"

export function opensMock(from: string, to: string): boolean {
  return to !== from && devMockRoute(to, "") !== undefined
}

interface MockBoot {
  path: string
  generation: number
  boot: QueryEntry<PageBoot>
}

function leave(boot: QueryEntry<PageBoot>): Promise<void> {
  const held = boot.get()
  if (held.status === "failed") return Promise.resolve()
  if (held.status === "ready") {
    stopPage(held.value.page)
    return Promise.resolve()
  }
  return Promise.allSettled([boot.read()]).then(([read]) => {
    if (read.status === "fulfilled") stopPage(read.value.page)
  })
}

function stopPage(page: Page): void {
  page.leaving.set("leaving")
  stopSession(page.current)
}

export function mockBoots(
  first: QueryEntry<PageBoot>,
  next: (after: Promise<void>) => QueryEntry<PageBoot>,
): { current: ReadonlyStore<MockBoot>; follow(): void } {
  const state = memoryStore<MockBoot>({ path: location.pathname, generation: 0, boot: first })
  const follow = () => {
    const held = state.get()
    const to = location.pathname
    if (to === held.path) return
    if (!opensMock(held.path, to)) return state.set({ ...held, path: to })
    state.set({ path: to, generation: held.generation + 1, boot: next(leave(held.boot)) })
  }
  const popped = liveStore(undefined, {
    whileSubscribed: () => {
      addEventListener("popstate", follow)
      return () => removeEventListener("popstate", follow)
    },
  })
  return { current: derived([state.readonly, popped], (boot) => boot), follow }
}
