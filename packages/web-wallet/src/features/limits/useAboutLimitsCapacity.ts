import { useMemo, useSyncExternalStore } from "react"
import {
  depositCapacityStore,
  evaluateCapacityEligibility,
  UNREAD,
  type PortalCapacityState,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import { fundingCapacityView } from "@obsidion/wallet-features/limits/fundingCapacity"
import { capacityFacts } from "@obsidion/wallet-features/limits/aboutLimitsFacts"
import type { CapacitySource } from "@obsidion/wallet-features/limits/capacitySources"
import type { CapacityFacts } from "@obsidion/wallet-features/limits/aboutLimitsView"

const noSubscribe = () => () => {}
const noState = () => undefined

/**
 * The sheet's capacity facts, from the shared registry's store for `source`. Only `active` resolves
 * the deployment's key; a recorded deposit never falls back to it.
 */
export function useAboutLimitsCapacity(
  source: CapacitySource,
  symbol: string,
): { facts: CapacityFacts; retry?: () => void } {
  const { page } = useSession()
  const keyRead = source.kind === "active" ? page.chain.capacityKey(source.token) : undefined
  const keyState = useStore(keyRead ?? UNREAD)
  const activeKey = keyState.status === "ready" ? keyState.value : undefined

  const key = source.kind === "key" ? source.key : activeKey
  const store = useMemo(() => (key ? depositCapacityStore(page, key) : undefined), [key, page])
  const state: PortalCapacityState | undefined = useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    store ? store.getState : noState,
  )

  if (source.kind === "pending") return { facts: { state: "loading" } }
  if (source.kind === "unresolved") return { facts: { state: "unavailable" }, retry: source.retry }
  if (keyRead && keyState.status === "failed") {
    return { facts: { state: "unavailable" }, retry: keyRead.refresh }
  }
  // The funding panel's rules and words for a current read with no amount: low, or none available.
  const eligibility =
    store && state
      ? evaluateCapacityEligibility({
          state,
          required: { status: "unknown" },
          now: Date.now(),
          staleAfterMs: store.policy.staleAfterMs,
        })
      : undefined
  const panel =
    eligibility?.kind === "amount-unknown"
      ? fundingCapacityView({
          eligibility,
          mode: "address",
          symbol,
          sentSymbol: symbol,
          exactCredit: true,
        })
      : undefined
  // A late timer can leave an old read marked fresh; the panel calls it out of date, and so does the sheet.
  const shown: PortalCapacityState | undefined =
    state?.status === "fresh" && eligibility?.kind === "stale"
      ? { ...state, status: "stale", reason: "age" }
      : state
  return { facts: capacityFacts(shown, symbol, panel), retry: store && (() => void store.retry()) }
}
