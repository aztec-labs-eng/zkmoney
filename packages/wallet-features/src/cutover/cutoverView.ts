import type { QueryState } from "@obsidion/front-core/headless"

export const SLOW_AFTER_MS = 10 * 60_000

export function elapsedSince(since: number | undefined, now: number): number | undefined {
  return since === undefined ? undefined : Math.max(0, now - since)
}

export function networkProven(state: QueryState<boolean>): boolean {
  return state.status === "ready" && state.value
}
