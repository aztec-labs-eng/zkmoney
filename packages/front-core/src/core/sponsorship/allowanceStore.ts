import type { ClaimFpcAllowance } from "@obsidion/sdk"
import type { QueryFactory, QueryState } from "../../engine/runtime/query"
import { derived, type ReadonlyStore } from "../../engine/store/store"
import { deriveAllowanceState, type SponsoredAllowanceState } from "./allowanceState"
import type { AllowanceUsage } from "./allowanceUsage"

/** One allowance read: the ClaimFPC instance and rail the account's batches use, and what it holds. */
export interface AllowanceRead {
  fpcAddress: string
  railId: number
  /** The account whose notes hold the allowance: the batches' payer. */
  payer: string
  allowance: ClaimFpcAllowance
  /** Absent when the split could not be read; the amount still stands. */
  usage?: AllowanceUsage
}

export type AllowanceSnapshot =
  | { status: "loading" }
  | {
      status: "ready"
      read: AllowanceRead
      state: SponsoredAllowanceState
      refreshing: boolean
      /** The last re-read failed, so `read` is from an earlier one. */
      error?: unknown
    }
  | { status: "unavailable"; error: unknown }

/** One session's sponsored allowance, read for the session's account. */
export interface SponsoredAllowance {
  /** A first reader reads it again; readers open together share that read. */
  readonly snapshot: ReadonlyStore<AllowanceSnapshot>
  /** Reads the amount and its split again; an amount read in flight is shared. */
  refresh(): void
}

/** How long a failed split waits before it is read again, while something shows it. */
const USAGE_RETRY = { baseMs: 5_000, maxMs: 60_000 }

/** A split, with the amount read it splits. */
type Split = { of: AllowanceRead; usage: AllowanceUsage | undefined }

/**
 * The amount, with the split of that same read: two reads do not show whether the allowance
 * refilled between them. The amount alone gates the block on an allowance that never renews.
 */
function selectAllowance(
  amount: QueryState<AllowanceRead>,
  split: QueryState<Split>,
): AllowanceSnapshot {
  if (amount.status === "pending") return { status: "loading" }
  if (amount.status === "failed") return { status: "unavailable", error: amount.error }
  const last = split.status === "ready" ? split.value : undefined
  const usage = last?.of === amount.value ? last.usage : undefined
  const read = usage ? { ...amount.value, usage } : amount.value
  return {
    status: "ready",
    read,
    state: deriveAllowanceState(read.allowance),
    refreshing: amount.refreshing,
    ...(amount.error !== undefined && { error: amount.error }),
  }
}

/**
 * The allowance over `read`. `readUsage` splits what spent it, after the amount is shown, so a slow
 * split never holds the amount. Both read again when a first reader opens, the split on the latest
 * amount read.
 */
export function sponsoredAllowance(
  query: QueryFactory,
  read: (signal: AbortSignal) => Promise<AllowanceRead>,
  readUsage: (read: AllowanceRead, signal: AbortSignal) => Promise<AllowanceUsage | undefined>,
): SponsoredAllowance {
  const amount = query<[], AllowanceRead>("sponsoredAllowance", { load: read, stale: 0 })()
  const split = query<[], Split>("sponsoredAllowanceUsage", {
    load: async (signal) => {
      let held = await amount.read(signal)
      for (;;) {
        const usage = await readUsage(held, signal)
        const latest = amount.get()
        if (signal.aborted || latest.status !== "ready" || latest.value === held)
          return { of: held, usage }
        // A newer amount landed during this split, so split it.
        held = latest.value
      }
    },
    stale: 0,
    retry: USAGE_RETRY,
  })()
  return {
    snapshot: derived([amount, split] as const, selectAllowance),
    refresh: () => split.refresh(),
  }
}
