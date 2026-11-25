/** What the upgrade and withdrawal pages read off their clocks and the network. */
import type { QueryState } from "@obsidion/front-core/headless"

/** Past this, a run's page says it is taking longer than expected (Figma 423:2188, 424:2798). */
export const SLOW_AFTER_MS = 10 * 60_000

/** How long a state that began at `since` has held at `now`; undefined before it first held. */
export function elapsedSince(since: number | undefined, now: number): number | undefined {
  return since === undefined ? undefined : Math.max(0, now - since)
}

/** True once the network's readiness read says it has proven a checkpoint. */
export function networkProven(state: QueryState<boolean>): boolean {
  return state.status === "ready" && state.value
}
