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

export function movesAsset(item: FeedItem, asset: AssetTokens): boolean {
  if (item.kind === "deposit") return same(depositSettlesIn(item.record), asset.held.underlying)
  if (item.kind === "bridgeIn")
    return !item.pays && same(item.record.outputToken, asset.held.underlying)
  if (item.kind === "withdrawal") return same(item.record.deployment?.l2Token, asset.held.l2Token)
  return false
}

export const movesInvesting = (item: FeedItem, assets: readonly AssetTokens[]): boolean =>
  assets.some((asset) => movesAsset(item, asset))

export type InvestingAssets =
  | { status: "pending" }
  | { status: "ready"; assets: readonly Pick<SpotAsset, "id" | "held">[] }
  | { status: "failed" }

export const NO_INVESTING_ASSETS: InvestingAssets = { status: "ready", assets: [] }

export function selectInvestingAssets(
  holdings: QueryState<readonly Pick<SpotAsset, "id" | "held">[]>,
): InvestingAssets {
  if (holdings.status === "ready") return { status: "ready", assets: holdings.value }
  return { status: holdings.status === "failed" && holdings.gaveUp ? "failed" : "pending" }
}

export const landingAsset = (
  settlesIn: string | undefined,
  assets: readonly Pick<SpotAsset, "id" | "held">[],
): string | undefined => assets.find((asset) => same(settlesIn, asset.held.underlying))?.id

export interface AssetArriving {
  units: bigint
  since: number | undefined
}

export const rescale = (atomic: bigint, from: number, to: number): bigint =>
  to >= from ? atomic * 10n ** BigInt(to - from) : atomic / 10n ** BigInt(from - to)

export const depositUnits = (
  { amountAtomic, tokenDecimals }: Pick<SipaDeposit, "amountAtomic" | "tokenDecimals">,
  decimals: number,
): bigint => rescale(BigInt(amountAtomic), tokenDecimals ?? decimals, decimals)

export function selectArriving(
  records: readonly SipaDeposit[],
  asset: Pick<SpotAsset, "held" | "decimals">,
  bridgeIns: readonly BridgeInRecord[] = [],
): AssetArriving | undefined {
  let units = 0n
  let since = Infinity
  let bridging = false
  const count = (net: ArrivingNet | undefined, gross: bigint, decimals: number): boolean => {
    if (net === "unknown") return false
    units += rescale(net ?? gross, decimals, asset.decimals)
    return true
  }
  const funded = new Set<string>()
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

export const arrivalAt = (grid: ArrivalGrid, since: number): number =>
  since + depositArrivalSeconds({ nowSeconds: Math.floor(since / 1000), ...grid }) * 1000

export function arrivalAhead(
  grid: ArrivalGrid | undefined,
  since: number,
  now: number,
): number | undefined {
  if (!grid) return undefined
  const at = arrivalAt(grid, since)
  return at > now ? at : undefined
}

export type AssetFigure = LineFigure | { kind: "arriving"; units: bigint }

export interface AssetPage {
  figure: AssetFigure | undefined
  units: bigint | undefined
  move: DayMove | undefined
  withdraw: "on" | "off" | "none"
  arriving: { at: number | undefined; more?: bigint } | undefined
}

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
