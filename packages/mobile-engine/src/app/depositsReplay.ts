// How far the deposits' replay got, which a $0 in the Wallet waits on.
import { memoryStore, type Milestones, type ReadonlyStore } from "@obsidion/front-core/headless"

/**
 * Where the replay of the account's past deposits stands: `running`, `overdue` once front-core's
 * wait for it ran out, or `ran` once a scan and the claims after it left nothing failed.
 */
export type DepositsReplay = "running" | "overdue" | "ran"

/**
 * Follows the deposits' replay. `milestones` are the ones the deposit Tasks mark, and `start` runs
 * the wait. The milestone's own wait ends on a timeout too, so only its mark says the replay ran.
 */
export function followDepositsReplay(milestones: Pick<Milestones, "mark" | "progress" | "after">): {
  state: ReadonlyStore<DepositsReplay>
  milestones: Pick<Milestones, "mark" | "progress">
  start(signal: AbortSignal): void
} {
  const state = memoryStore<DepositsReplay>("running")
  return {
    state: state.readonly,
    milestones: {
      mark(milestone) {
        milestones.mark(milestone)
        if (milestone === "depositsReplayed") state.set("ran")
      },
      progress: milestones.progress,
    },
    start(signal) {
      void milestones.after({ firstBalance: true, depositsReplayed: true }, signal).then((over) => {
        if (over) state.update((now) => (now === "running" ? "overdue" : now))
      })
    },
  }
}
