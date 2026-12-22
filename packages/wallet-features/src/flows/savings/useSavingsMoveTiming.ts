import type { SavingsMoveTiming, Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"

export function useSavingsMoveTiming({
  page,
}: Pick<Session, "page">): SavingsMoveTiming | undefined {
  const timing = useStore(page.savingsMoveTiming())
  return timing.status === "ready" ? timing.value : undefined
}
