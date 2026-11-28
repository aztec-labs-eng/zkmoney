import { useState } from "react"
import { memoryStore, type Page } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

/**
 * Whole seconds since `at`, unix ms, on the page's once-a-second clock. Unknown while `at` is, and
 * the clock does not tick until then.
 */
export function useSecondsSince(
  { page }: { page: Pick<Page, "seconds"> },
  at: number | undefined,
): number | undefined {
  const [noClock] = useState(() => memoryStore(0).readonly)
  const now = useStore(at === undefined ? noClock : page.seconds)
  return at === undefined ? undefined : Math.max(0, Math.floor((now - at) / 1000))
}
