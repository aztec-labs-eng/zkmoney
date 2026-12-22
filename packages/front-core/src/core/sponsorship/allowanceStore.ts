import type { ClaimFpcAllowance } from "@obsidion/sdk"
import type { QueryFactory, QueryState } from "../../engine/runtime/query"
import { derived, type ReadonlyStore } from "../../engine/store/store"
import { deriveAllowanceState, type SponsoredAllowanceState } from "./allowanceState"
import type { AllowanceUsage } from "./allowanceUsage"

export interface AllowanceRead {
  fpcAddress: string
  railId: number
  payer: string
  allowance: ClaimFpcAllowance
  usage?: AllowanceUsage
}

export type AllowanceSnapshot =
  | { status: "loading" }
  | {
      status: "ready"
      read: AllowanceRead
      state: SponsoredAllowanceState
      refreshing: boolean
      error?: unknown
    }
  | { status: "unavailable"; error: unknown }

export interface SponsoredAllowance {
  readonly snapshot: ReadonlyStore<AllowanceSnapshot>
  refresh(): void
}

const USAGE_RETRY = { baseMs: 5_000, maxMs: 60_000 }

type Split = { of: AllowanceRead; usage: AllowanceUsage | undefined }

function selectAllowance(
  counted: QueryState<AllowanceRead>,
  split: QueryState<Split>,
): AllowanceSnapshot {
  if (counted.status === "pending") return { status: "loading" }
  if (counted.status === "failed") return { status: "unavailable", error: counted.error }
  const last = split.status === "ready" ? split.value : undefined
  const usage = last?.of === counted.value ? last.usage : undefined
  const read = usage ? { ...counted.value, usage } : counted.value
  return {
    status: "ready",
    read,
    state: deriveAllowanceState(read.allowance),
    refreshing: counted.refreshing,
    ...(counted.error !== undefined && { error: counted.error }),
  }
}

export function sponsoredAllowance(
  query: QueryFactory,
  read: (signal: AbortSignal) => Promise<AllowanceRead>,
  readUsage: (read: AllowanceRead, signal: AbortSignal) => Promise<AllowanceUsage | undefined>,
): SponsoredAllowance {
  const count = query<[], AllowanceRead>("sponsoredAllowance", { load: read, stale: 0 })()
  const split = query<[], Split>("sponsoredAllowanceUsage", {
    load: async (signal) => {
      let counted = await count.read(signal)
      for (;;) {
        const usage = await readUsage(counted, signal)
        const latest = count.get()
        if (signal.aborted || latest.status !== "ready" || latest.value === counted)
          return { of: counted, usage }
        counted = latest.value
      }
    },
    stale: 0,
    retry: USAGE_RETRY,
  })()
  return {
    snapshot: derived([count, split] as const, selectAllowance),
    refresh: () => split.refresh(),
  }
}
