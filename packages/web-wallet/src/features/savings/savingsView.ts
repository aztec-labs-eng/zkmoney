/**
 * What the Savings surfaces show. A deployment with vault positions reads them from the positions
 * engine's stores; one with only Sky's escrow feature reads the escrow source, until D7 retires it.
 */
import { useSavings, useStore } from "@obsidion/front-core"
import type {
  Feed,
  PositionMoveItem,
  PositionsRegistry,
  SavingsItem,
  SavingsPosition,
} from "@obsidion/front-core"
import { USD_DECIMALS, toUsd } from "@obsidion/front-core/positions"
import type { PositionHolding, PositionHoldings } from "@obsidion/front-core/positions"
import { useSession } from "../../session/session"

/** Whether the registry shows a vault position: the Savings surfaces then run on the engine. */
export const onEngine = (registry: PositionsRegistry | undefined): boolean =>
  !!registry?.positions.some((position) => position.kind !== "sky")

/** Whether the registry shows a position of either kind: what shows the Savings surfaces. */
export const savingsShown = (registry: PositionsRegistry | undefined): boolean =>
  !!registry?.positions.length

/** The Savings account's list: the vault moves on the engine, else the escrow's moves. */
export const savingsFeed = (
  feed: Feed,
  engine: boolean,
): { items: readonly (SavingsItem | PositionMoveItem)[]; hydrated: boolean } =>
  engine ? feed.positions : feed.savings

export interface SavingsView {
  /** The Savings surfaces show. */
  available: boolean
  /** The figures are read, with a value or not. */
  hydrated: boolean
  /** Every position held, as one. Its `value`, `sharePrice` and `shares` are in USD base units. */
  position: SavingsPosition | null
  /** Each held vault position, when more than one is held. */
  lines: PositionHolding[]
  /** Set when the vault positions run on the engine. */
  holdings?: PositionHoldings
}

const ONE = 10n ** BigInt(USD_DECIMALS)

/** The held positions as one figure: their total, at the rate of their mix. */
export function totalPosition(holdings: PositionHoldings): SavingsPosition | null {
  if (!holdings.hydrated || holdings.total === undefined) return null
  const read = holdings.positions.filter((p) => p.figure)
  const lead = read.find((p) => (p.usd ?? 0n) > 0n) ?? read[0]
  const figure = lead?.figure
  const sharePrice = figure
    ? (toUsd(figure.sharePrice, figure.asset.decimals) * ONE) / 10n ** BigInt(figure.shareDecimals)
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
  const escrow = useSavings()
  const engine = useStore(session.positions, onEngine)
  const holdings = useStore(session.positionHoldings)
  if (!engine) return { ...escrow, lines: [] }
  const held = holdings.positions.filter((p) => (p.usd ?? 0n) > 0n)
  return {
    available: true,
    hydrated: holdings.hydrated,
    position: totalPosition(holdings),
    lines: held.length > 1 ? held : [],
    holdings,
  }
}
