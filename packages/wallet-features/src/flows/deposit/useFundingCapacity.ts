import { useCallback, useMemo } from "react"
import type {
  CapacityEligibility,
  Page,
  PortalCapacityState,
  PortalCapacityKey,
  PortalCapacityRegistry,
  PortalCapacityStore,
  QueryEntry,
  RequiredCredit,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import {
  fundingCapacityView,
  fundingRequired,
  type FundingCapacityView,
  type FundingMode,
} from "../../limits/fundingCapacity"
import {
  depositCapacityStore,
  fundingEligibility,
  UNREAD,
  type UnknownCapacityPolicy,
} from "@obsidion/front-core/headless"

export interface FundingCapacity {
  view: FundingCapacityView
  eligibility: CapacityEligibility
  store?: PortalCapacityStore
  required: RequiredCredit
  retry: () => void
}

export function useFundingCapacity(
  {
    page,
  }: {
    page: Pick<Page, "now" | "seconds"> & {
      capacity: PortalCapacityRegistry
      chain: { capacityKey(rowToken?: string): QueryEntry<PortalCapacityKey> }
    }
  },
  input: {
    rowToken?: string
    amountAtomic?: bigint
    decimals: number
    exactCredit: boolean
    mode: FundingMode
    symbol: string
    sentSymbol: string
    minimumAtomic?: bigint
    unknownCapacity?: UnknownCapacityPolicy
  },
): FundingCapacity {
  const keyRead = page.chain.capacityKey(input.rowToken)
  const keyState = useStore(keyRead)
  const key = keyState.status === "ready" ? keyState.value : undefined
  const keyFailed = keyState.status === "failed"

  const store = useMemo(() => (key ? depositCapacityStore(page, key) : undefined), [key, page])
  useStore(store?.reads ?? UNREAD)
  const state: PortalCapacityState | undefined = useStore(page.seconds, (at) => store?.state(at))

  const { amountAtomic, decimals, exactCredit } = input
  const required: RequiredCredit = useMemo(
    () => fundingRequired(store?.key.token, { amountAtomic, decimals, exactCredit }),
    [store, exactCredit, amountAtomic, decimals],
  )

  const eligibility: CapacityEligibility =
    store && state
      ? fundingEligibility({
          state,
          required,
          now: page.now(),
          staleAfterMs: store.policy.staleAfterMs,
          unknownCapacity: input.unknownCapacity,
        })
      : keyFailed
      ? { kind: "unavailable", error: new Error("capacity key unavailable") }
      : { kind: "checking" }

  const retry = useCallback(() => {
    if (store) void store.retry()
    else keyRead.refresh()
  }, [store, keyRead])

  const view = fundingCapacityView({ ...input, eligibility })
  return { view, eligibility, store, required, retry }
}
