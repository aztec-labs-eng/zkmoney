import {
  depositArrivalSeconds,
  depositSettlesIn,
  isSettledSipaPhase,
  isUnfundedSipaDeposit,
  type ArrivalGrid,
  type BridgeInRecord,
  type FeedItem,
  type InvestLineFigures,
  type QueryState,
  type SipaDeposit,
  type SpotAsset,
} from "@obsidion/front-core/headless"
import { lineFigure, worthMove, type DayMove, type LineFigure } from "./investView"
import { bridgeInNet, depositNet, type ArrivingNet } from "../deposit/arrivingNet"
import { selectFigure, type FigureSync } from "../../balanceFigure"

type AssetTokens = Pick<SpotAsset, "held">

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase()

/**
 * Whether a feed item moves `asset`: a deposit that settles in its token, a bridge-in on its way
 * that lands it, or a withdrawal that burns it.
 */
export function movesAsset(item: FeedItem, asset: AssetTokens): boolean {
  if (item.kind === "deposit") return same(depositSettlesIn(item.record), asset.held.underlying)
  if (item.kind === "bridgeIn")
    return !item.pays && same(item.record.outputToken, asset.held.underlying)
  if (item.kind === "withdrawal") return same(item.record.deployment?.l2Token, asset.held.l2Token)
  return false
}

/** Whether a feed item moves any of `assets`. */
export const movesInvesting = (item: FeedItem, assets: readonly AssetTokens[]): boolean =>
  assets.some((asset) => movesAsset(item, asset))

/** The investing assets the profile's `portals.invest` names, as their read stands. */
export type InvestingAssets =
  | { status: "pending" }
  | { status: "ready"; assets: readonly Pick<SpotAsset, "id" | "held">[] }
  | { status: "failed" }

/** No investing asset: a Session that cannot invest, or a deployment without Investments. */
export const NO_INVESTING_ASSETS: InvestingAssets = { status: "ready", assets: [] }

/**
 * Every investing asset the profile's `portals.invest` names with a bridge in the deployment, listed
 * or delisted, held or not: what moves one shows under Investments, and everything else under
 * Wallet. Neither a listing nor a balance moves a row between them. A failed read is pending while
 * its retries last, and failed once they give up.
 */
export function selectInvestingAssets(
  holdings: QueryState<readonly Pick<SpotAsset, "id" | "held">[]>,
): InvestingAssets {
  if (holdings.status === "ready") return { status: "ready", assets: holdings.value }
  return { status: holdings.status === "failed" && holdings.gaveUp ? "failed" : "pending" }
}

/**
 * The id of the investing asset a deposit that settles in `settlesIn` lands in; undefined when it
 * lands in Wallet.
 */
export const landingAsset = (
  settlesIn: string | undefined,
  assets: readonly Pick<SpotAsset, "id" | "held">[],
): string | undefined => assets.find((asset) => same(settlesIn, asset.held.underlying))?.id

/** What of an asset is on its way to the account. */
export interface AssetArriving {
  /** In the asset's base units. */
  units: bigint
  /**
   * When the earliest of its deposits was funded, ms epoch. Undefined while a bridge-in is still on
   * its way to its deposit address: nothing times its arrival before the address is funded.
   */
  since: number | undefined
}

/** `atomic` of a token with `from` decimals, in an asset's `to` decimals. */
export const rescale = (atomic: bigint, from: number, to: number): bigint =>
  to >= from ? atomic * 10n ** BigInt(to - from) : atomic / 10n ** BigInt(from - to)

/** What a deposit pays, in its asset's base units. */
export const depositUnits = (
  { amountAtomic, tokenDecimals }: Pick<SipaDeposit, "amountAtomic" | "tokenDecimals">,
  decimals: number,
): bigint => rescale(BigInt(amountAtomic), tokenDecimals ?? decimals, decimals)

/**
 * The deposits still on their way that settle in `asset`; undefined when none is. A deposit waiting
 * on its owner's recovery, or one whose address was never funded, is not on its way. A bridge-in of
 * the asset's token is, pending or filled, until its address shows the funds, as the feed shows it.
 */
export function selectArriving(
  records: readonly SipaDeposit[],
  asset: Pick<SpotAsset, "held" | "decimals">,
  bridgeIns: readonly BridgeInRecord[] = [],
): AssetArriving | undefined {
  let units = 0n
  let since = Infinity
  let bridging = false
  // Each counts its net, its gross where its sweep swaps it. One with no fee stored yet is not
  // counted: the page says money is on its way only once it knows exactly how much.
  const count = (net: ArrivingNet | undefined, gross: bigint, decimals: number): boolean => {
    if (net === "unknown") return false
    units += rescale(net ?? gross, decimals, asset.decimals)
    return true
  }
  const funded = new Set<string>()
  // A funded address's bridge-in carries the fee its review quoted, until the scan stores one.
  const bridged = new Map(bridgeIns.map((b) => [b.recipient.toLowerCase(), b]))
  for (const record of records) {
    if (isUnfundedSipaDeposit(record)) continue
    funded.add(record.sipaAddress.toLowerCase())
    if (isSettledSipaPhase(record.phase) || record.phase === "recoverable") continue
    if (!same(depositSettlesIn(record), asset.held.underlying)) continue
    const bridge = bridged.get(record.sipaAddress.toLowerCase())
    const counted = count(
      bridge ? bridgeInNet(bridge, record) : depositNet(record),
      BigInt(record.amountAtomic),
      record.tokenDecimals ?? asset.decimals,
    )
    if (counted) since = Math.min(since, record.startTime)
  }
  for (const bridge of bridgeIns) {
    if (bridge.pays || (bridge.status !== "pending" && bridge.status !== "filled")) continue
    if (!same(bridge.outputToken, asset.held.underlying)) continue
    if (funded.has(bridge.recipient.toLowerCase())) continue
    if (count(bridgeInNet(bridge, undefined), BigInt(bridge.outputAmount), bridge.outputDecimals))
      bridging = true
  }
  if (!bridging && since === Infinity) return undefined
  return {
    units,
    since: bridging || since === Infinity ? undefined : since,
  }
}

/** When a deposit funded at `since` should credit the balance, ms epoch, from the slot grid. */
export const arrivalAt = (grid: ArrivalGrid, since: number): number =>
  since + depositArrivalSeconds({ nowSeconds: Math.floor(since / 1000), ...grid }) * 1000

/**
 * When a deposit funded at `since` should arrive, ms epoch, while that is still ahead of `now`.
 * Undefined while the slot grid is unread, or once the time has passed and the deposit is late.
 */
export function arrivalAhead(
  grid: ArrivalGrid | undefined,
  since: number,
  now: number,
): number | undefined {
  if (!grid) return undefined
  const at = arrivalAt(grid, since)
  return at > now ? at : undefined
}

/** What an asset page's holding card shows in its place of the worth. */
export type AssetFigure =
  | LineFigure
  /** Nothing held, and `units` on the way. */
  | { kind: "arriving"; units: bigint }

/** An asset page's holding card. */
export interface AssetPage {
  /** Undefined while the line is unread. */
  figure: AssetFigure | undefined
  /**
   * The units held, under the figure; undefined while they are unread, while none are found yet in
   * the sync, and while some are arriving.
   */
  units: bigint | undefined
  /** The worth's move today, once held, priced and the day's change is read. */
  move: DayMove | undefined
  /**
   * Withdraw: `on` while some is held, `off` while none is and a deposit is on its way, which
   * shows why. `none` leaves it out.
   */
  withdraw: "on" | "off" | "none"
  /**
   * A deposit on its way: when it arrives, ms epoch, or undefined to say only that it is coming.
   * `more`: what arrives beside what is held, which the card names in place of when.
   */
  arriving: { at: number | undefined; more?: bigint } | undefined
}

/**
 * The holding card of an asset `line`'s page, from what is arriving, the day's change, how far the
 * balances are read and the clock.
 */
export function selectAssetPage({
  line,
  hidden,
  sync,
  arriving,
  change,
  grid,
  now,
}: {
  line: Pick<InvestLineFigures, "units" | "value" | "priceFailed">
  hidden: boolean
  sync: FigureSync
  arriving: AssetArriving | undefined
  change: QueryState<number> | undefined
  grid: ArrivalGrid | undefined
  now: number
}): AssetPage {
  const { units, value } = line
  const held = (units ?? 0n) > 0n
  const waiting = !held && arriving !== undefined
  const figure: AssetFigure | undefined =
    waiting && !hidden
      ? {
          kind: "arriving",
          units: arriving.units,
        }
      : lineFigure(line, hidden, sync)
  return {
    figure,
    units: waiting ? undefined : selectFigure(units, sync).value,
    move:
      held && value !== undefined && change?.status === "ready" && !hidden
        ? worthMove(value, change.value)
        : undefined,
    withdraw: held ? "on" : waiting ? "off" : "none",
    arriving: arriving && {
      at: arriving.since === undefined ? undefined : arrivalAhead(grid, arriving.since, now),
      ...(held && { more: arriving.units }),
    },
  }
}
