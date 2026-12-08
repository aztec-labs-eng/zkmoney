import type { SavingsMoveTiming, Session } from "@zkmoney/front-core/headless"
import { useStore } from "@zkmoney/front-core/react"

/** The shared timing once the wallet is up; undefined while it loads or where a read failed. */
export function useSavingsMoveTiming({
  page,
}: Pick<Session, "page">): SavingsMoveTiming | undefined {
  const timing = useStore(page.savingsMoveTiming())
  return timing.status === "ready" ? timing.value : undefined
}
