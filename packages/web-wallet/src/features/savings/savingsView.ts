/** What the Savings surfaces show, from the yield holdings' stores. */
import { useMemo } from "react"
import { SHARE, useStore } from "@obsidion/front-core"
import type { EscrowMoveItem, Feed, MoveItem, SavingsPosition } from "@obsidion/front-core"
import { USD_DECIMALS, assetsUsd, sharesUsd } from "@obsidion/front-core/holdings"
import type {
  HoldingValue,
  HoldingsRegistry,
  YieldHolding,
  YieldValues,
} from "@obsidion/front-core/holdings"
import { useSession } from "../../session/session"
import { useDepositTokens, type DepositTokens } from "../sipa/loadDepositFacts"

/** Whether a yield holding shows: what shows the Savings surfaces. */
export const savingsShown = (values: YieldValues): boolean => values.holdings.length > 0

/** A move on the Savings account's list: a vault move, or a Sky escrow move. */
export type SavingsListItem = MoveItem | EscrowMoveItem

/** The Savings account's moves, newest first. */
export const savingsList = (
  feed: Pick<Feed, "moves" | "escrow">,
): { items: SavingsListItem[]; hydrated: boolean } => ({
  items: [...feed.moves.items, ...feed.escrow.items].sort((a, b) => b.ts - a.ts),
  hydrated: feed.moves.hydrated && feed.escrow.hydrated,
})

export interface SavingsView {
  /** The Savings surfaces show. */
  available: boolean
  /** The figures are read, with a value or not. */
  hydrated: boolean
  /** Every holding held, as one. Its `value`, `sharePrice` and `shares` are in USD base units. */
  position: SavingsPosition | null
  /** Each held yield holding, when more than one is held. */
  lines: HoldingValue[]
  holdings: YieldValues
}

const ONE = 10n ** BigInt(USD_DECIMALS)

/** The held holdings as one figure: their total, at the rate of their mix. */
export function totalPosition(holdings: YieldValues): SavingsPosition | null {
  if (!holdings.hydrated || holdings.total === undefined) return null
  const read = holdings.holdings.filter((p) => p.figure)
  const lead = read.find((p) => (p.usd ?? 0n) > 0n) ?? read[0]
  const figure = lead?.figure
  const sharePrice = figure
    ? (assetsUsd(figure.sharePrice, figure) * ONE) / 10n ** BigInt(figure.shareDecimals)
    : ONE
  const readAt = Math.min(...read.map((p) => p.figure!.readAt))
  const sharesReadAt = Math.max(0, ...holdings.holdings.map((p) => p.sharesReadAt ?? 0))
  return {
    shares: (holdings.total * ONE) / sharePrice,
    value: holdings.total,
    sharePrice,
    ...(holdings.apy === undefined ? {} : { apy: holdings.apy }),
    readAt: Number.isFinite(readAt) ? readAt : 0,
    ...(sharesReadAt ? { sharesReadAt } : {}),
  }
}

export function useSavingsView(): SavingsView {
  const session = useSession()
  const holdings = useStore(session.yieldValues)
  const held = holdings.holdings.filter((p) => (p.usd ?? 0n) > 0n)
  return {
    available: savingsShown(holdings),
    hydrated: holdings.hydrated,
    position: totalPosition(holdings),
    // An exit-only holding is named even alone: it takes no more funds.
    lines: held.length > 1 || held.some((p) => p.exitOnly) ? held : [],
    holdings,
  }
}

/** Where a SIPA deposit or an upgrade lands in Savings: its L1 share token and USD per `SHARE`. */
export interface SavingsArrival {
  token: string
  /** Undefined until the holding's figure is read. */
  sharePrice?: bigint
}

/**
 * The first yield holding a product deposit row settles in; undefined until the registry and the
 * rows are read.
 */
export function savingsArrival(
  registry: HoldingsRegistry<YieldHolding> | undefined,
  holdings: YieldValues,
  tokens: DepositTokens | undefined,
): SavingsArrival | null | undefined {
  if (!registry || !tokens) return undefined
  const products = new Set(
    tokens.options.filter((t) => !tokens.offered.includes(t)).map((t) => t.settlesIn.toLowerCase()),
  )
  const holding = registry.holdings.find((p) => products.has(p.held.underlying.toLowerCase()))
  if (!holding) return null
  const figure = holdings.holdings.find((p) => p.featureId === holding.featureId)?.figure
  return {
    token: holding.held.underlying,
    ...(figure ? { sharePrice: sharesUsd(SHARE, figure) } : {}),
  }
}

/** {@link savingsArrival}, and when the Savings shares were last read. */
export function useSavingsArrival(): {
  arrival: SavingsArrival | null | undefined
  sharesReadAt?: number
} {
  const session = useSession()
  const registry = useStore(session.holdings.yield)
  const holdings = useStore(session.yieldValues)
  const tokens = useDepositTokens()
  const arrival = useMemo(
    () => savingsArrival(registry, holdings, tokens),
    [registry, holdings, tokens],
  )
  return { arrival, sharesReadAt: totalPosition(holdings)?.sharesReadAt }
}
