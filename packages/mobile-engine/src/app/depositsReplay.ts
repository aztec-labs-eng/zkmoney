// How far the deposits' replay got, which says whether the Wallet's $0 is known.
import { memoryStore, type Milestones, type ReadonlyStore } from "@obsidion/front-core/headless"

/**
 * Where the replay of the account's past deposits stands: `running`, `overdue` once front-core's
 * wait for it ran out, or `ran` once a claim run left none to read.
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

/**
 * Whether a balance of `atomic` is worth showing. One above $0 always is. A $0 is once the replay
 * ran: before that, the account's money may be in a deposit still to be read. An account the sign-up
 * on this page made (`isNew`) has no past deposit, so its $0 is known at once.
 */
export const balanceKnown = (atomic: bigint, replay: DepositsReplay, isNew: boolean): boolean =>
  atomic > 0n || replay === "ran" || isNew
