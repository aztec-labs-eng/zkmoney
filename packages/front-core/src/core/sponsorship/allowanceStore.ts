import { bestEffort } from "@obsidion/core/errors"
import type { ClaimFpcAllowance } from "@obsidion/sdk"
import { ON_DEMAND, resource, type ResourceState } from "../../engine/resource"
import { derived, type ReadonlyStore } from "../../engine/store"
import { deriveAllowanceState, type SponsoredAllowanceState } from "./allowanceState"
import type { AllowanceUsage } from "./allowanceUsage"

/** One allowance read: the ClaimFPC instance and rail the account's batches use, and what it holds. */
export interface AllowanceRead {
  fpcAddress: string
  railId: number
  /** The account whose notes hold the allowance: the batches' payer. */
  payer: string
  allowance: ClaimFpcAllowance
  /** Absent when the split could not be read; the count still stands. */
  usage?: AllowanceUsage
}

export type AllowanceSnapshot =
  | { status: "loading" }
  | { status: "ready"; read: AllowanceRead; state: SponsoredAllowanceState; refreshing: boolean }
  | { status: "unavailable"; error: unknown }

/** One session's sponsored-transaction allowance, read for the session's account. */
export interface SponsoredAllowance {
  /** Each new reader reads it again, and the last count shows until that read lands. */
  readonly snapshot: ReadonlyStore<AllowanceSnapshot>
  /** Reads it again; a read in flight is shared. */
  refresh(): void
}

const snapshotOf = (
  count: ResourceState<AllowanceRead>,
  usage: ResourceState<{ usage?: AllowanceUsage }>,
): AllowanceSnapshot => {
  if (count.status === "pending") return { status: "loading" }
  if (count.status === "failed") return { status: "unavailable", error: count.error }
  const split = usage.status === "ready" ? usage.value.usage : undefined
  const read = split ? { ...count.value, usage: split } : count.value
  // The count's read alone: a slow split must not hold the block on a known zero.
  const refreshing = count.refreshing === true
  return { status: "ready", read, state: deriveAllowanceState(read.allowance), refreshing }
}

/**
 * The allowance over `read`. `readUsage` splits what spent it, after the count is shown, so a slow
 * split never holds the count.
 */
export function sponsoredAllowance(
  read: () => Promise<AllowanceRead>,
  readUsage?: (read: AllowanceRead) => Promise<AllowanceUsage | undefined>,
): SponsoredAllowance {
  const count = resource("sponsoredAllowance", { ...ON_DEMAND, keep: 0 }, read)
  // A new count keeps the last split on screen until its own lands.
  const usage = resource(
    "sponsoredAllowanceUsage",
    { from: [count], lazy: true, retry: "onDemand", holdOnChange: true },
    async ([counted]) => ({
      usage: readUsage && (await bestEffort("unknown", readUsage(counted))),
    }),
  )
  const view = derived([count, usage], snapshotOf)
  const refresh = () => usage.demand()
  return {
    snapshot: {
      get: view.get,
      subscribe(listener) {
        const off = view.subscribe(listener)
        refresh()
        return off
      },
    },
    refresh,
  }
}
