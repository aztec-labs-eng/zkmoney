/** What the Savings surfaces show, from the positions engine's stores. */
import { useMemo } from "react"
import { SHARE, useStore } from "@obsidion/front-core"
import type { PositionsRegistry, SavingsPosition } from "@obsidion/front-core"
import { USD_DECIMALS, assetsUsd, sharesUsd } from "@obsidion/front-core/positions"
import type { PositionHolding, PositionHoldings } from "@obsidion/front-core/positions"
import { useSession } from "../../session/session"
import { useDepositTokens, type DepositTokens } from "../sipa/loadDepositFacts"

/** Whether the registry shows a position: what shows the Savings surfaces. */
export const savingsShown = (registry: PositionsRegistry | undefined): boolean =>
  !!registry?.positions.length

export interface SavingsView {
  /** The Savings surfaces show. */
  available: boolean
  /** The figures are read, with a value or not. */
  hydrated: boolean
  /** Every position held, as one. Its `value`, `sharePrice` and `shares` are in USD base units. */
  position: SavingsPosition | null
  /** Each held vault position, when more than one is held. */
  lines: PositionHolding[]
  holdings: PositionHoldings
}

const ONE = 10n ** BigInt(USD_DECIMALS)

/** The held positions as one figure: their total, at the rate of their mix. */
export function totalPosition(holdings: PositionHoldings): SavingsPosition | null {
  if (!holdings.hydrated || holdings.total === undefined) return null
  const read = holdings.positions.filter((p) => p.figure)
  const lead = read.find((p) => (p.usd ?? 0n) > 0n) ?? read[0]
  const figure = lead?.figure
  const sharePrice = figure
    ? (assetsUsd(figure.sharePrice, figure) * ONE) / 10n ** BigInt(figure.shareDecimals)
    : ONE
  const readAt = Math.min(...read.map((p) => p.figure!.readAt))
  const sharesReadAt = Math.max(0, ...holdings.positions.map((p) => p.sharesReadAt ?? 0))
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
  const available = useStore(session.positions, savingsShown)
  const holdings = useStore(session.positionHoldings)
  const held = holdings.positions.filter((p) => (p.usd ?? 0n) > 0n)
  return {
    available,
    hydrated: holdings.hydrated,
    position: totalPosition(holdings),
    lines: held.length > 1 ? held : [],
    holdings,
  }
}

/** Where a SIPA deposit or an upgrade lands in Savings: its L1 share token and USD per `SHARE`. */
export interface SavingsArrival {
  token: string
  /** Undefined until the position's figure is read. */
  sharePrice?: bigint
}

/**
 * The first vault position a product deposit row settles in; undefined until the registry and the
 * rows are read.
 */
export function savingsArrival(
  registry: PositionsRegistry | undefined,
  holdings: PositionHoldings,
  tokens: DepositTokens | undefined,
): SavingsArrival | null | undefined {
  if (!registry || !tokens) return undefined
  const products = new Set(
    tokens.options.filter((t) => !tokens.offered.includes(t)).map((t) => t.settlesIn.toLowerCase()),
  )
  const position = registry.positions.find(
    (p) => p.kind === "vault" && products.has(p.position.underlying.toLowerCase()),
  )
  if (!position) return null
  const figure = holdings.positions.find((p) => p.featureId === position.featureId)?.figure
  return {
    token: position.position.underlying,
    ...(figure ? { sharePrice: sharesUsd(SHARE, figure) } : {}),
  }
}

/** {@link savingsArrival}, and when the Savings shares were last read. */
export function useSavingsArrival(): {
  arrival: SavingsArrival | null | undefined
  sharesReadAt?: number
} {
  const session = useSession()
  const registry = useStore(session.positions)
  const holdings = useStore(session.positionHoldings)
  const tokens = useDepositTokens()
  const arrival = useMemo(
    () => savingsArrival(registry, holdings, tokens),
    [registry, holdings, tokens],
  )
  return { arrival, sharesReadAt: totalPosition(holdings)?.sharesReadAt }
}
