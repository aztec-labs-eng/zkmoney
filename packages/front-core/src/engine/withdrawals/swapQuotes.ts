import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Query, QueryFactory, QueryState } from "../runtime/query"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { formatUnits } from "viem"
import type { SwapArgs, SwapQuote, WithdrawalQuoteState } from "./routeQuote"

export const SWAP_QUOTE_REFRESH_MS = 30_000

export const SWAP_QUOTE_MAX_AGE_MS = 2 * SWAP_QUOTE_REFRESH_MS

export const ACTIVE_SOURCE = "active"

export type RouteKey = SwapArgs & { source: string | null }

export type SwapKey = RouteKey & { source: string }

export type SwapQuotes = Query<[SwapKey], SwapQuote>

export const priced = (key: RouteKey): key is SwapKey => key.source !== null

export interface SwapQuoteDeps {
  active: (signal: AbortSignal) => Promise<OxideEnvTuple>
  token: (token: string) => Promise<OxideEnvTuple>
  simulate: (args: SwapArgs, tuple: OxideEnvTuple) => Promise<SwapQuote>
}

export const swapQuotes = (query: QueryFactory, deps: SwapQuoteDeps): SwapQuotes =>
  query<[SwapKey], SwapQuote>("swapQuote", {
    load: async ({ source, ...args }, signal) =>
      deps.simulate(
        args,
        source === ACTIVE_SOURCE ? await deps.active(signal) : await deps.token(source),
      ),
    poll: SWAP_QUOTE_REFRESH_MS,
  })

export const swapsTo = (key: SwapArgs) => key.output !== "DAI" || (key.daiForGas ?? 0n) > 0n

export const sameRoute = (a: RouteKey, b: RouteKey) =>
  a.source === b.source &&
  a.output === b.output &&
  (a.daiForGas ?? 0n) > 0n === (b.daiForGas ?? 0n) > 0n

export const feeOf = (state: QueryState<SwapQuote>) =>
  state.status === "ready" ? state.value.fee : undefined

type Read = { key: RouteKey; state: QueryState<SwapQuote> }

export function shownQuote(typed: RouteKey, held: Read, before?: Read): WithdrawalQuoteState {
  const { key, state } = held
  if (key === typed && state.status === "failed") return { status: "unavailable" }
  if (key === typed && state.status === "ready")
    return state.error === undefined
      ? { status: "ready", ...state.value }
      : { status: "unavailable" }
  if (!sameRoute(key, typed)) return { status: "loading" }
  const carried = before && sameRoute(before.key, typed) ? feeOf(before.state) : undefined
  return { status: "loading", fee: feeOf(state) ?? carried }
}

export const SWAP_DEBOUNCE_MS = 300

export const FLOOR_SETTLE_ATOMIC = 10n ** 16n

export function settledFloor(previous: bigint, learned: bigint | undefined): bigint {
  if (learned === undefined || previous === 0n) return learned ?? previous
  const delta = learned > previous ? learned - previous : previous - learned
  return delta < FLOOR_SETTLE_ATOMIC ? previous : learned
}

export function swapFloorAtomic(state: WithdrawalQuoteState): bigint {
  return state.fee?.floorAtomic ?? 0n
}

export function withdrawalFeeDisplay(state: WithdrawalQuoteState): string | undefined {
  return state.fee ? formatUnits(state.fee.floorAtomic, DEFAULT_DECIMALS) : undefined
}
