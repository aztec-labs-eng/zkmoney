import { parseUnits } from "viem"
import type {
  ArrivalGrid,
  AssetPrice,
  FeedItem,
  MoveItem,
  SavingsMoveEta,
} from "@obsidion/front-core/headless"
import { assetFigure, usdAtomicFloor } from "../../format"
import { arrivalAhead, depositUnits, rescale } from "./investAsset"
import { USUAL_ORDER_MS, orderStatus, tradeSide } from "./investTrade"
import { unitsUsd } from "./investView"

/** The fewest and most decimals an activity amount shows. */
const PLACES = { min: 2, max: 4 }

/** U+2212, the minus sign an amount that leaves shows. */
const MINUS = "\u2212"

/** One row of an investing asset's activity, as its page lists it. */
export interface AssetActivityRow {
  item: FeedItem
  kind: "deposit" | "withdraw" | "buy" | "sell"
  /**
   * `pending` while it runs, `done` once it landed, `failed` once it stopped. `unrun`: an order the
   * relayer gave up on, whose money its detail sends to an Ethereum address. `recovered`: a deposit
   * whose money went back to Ethereum.
   */
  status: "pending" | "unrun" | "done" | "failed" | "recovered"
  /** The feed item's time, ms epoch. */
  ts: number
  /**
   * While a deposit or an order runs: when it should arrive, ms epoch, or undefined to say only
   * that it is coming. Absent once it ends, and on a withdrawal.
   */
  arriving?: { at: number | undefined }
  /**
   * `+` for what comes in, a deposit or a buy; U+2212 for what leaves. A recovered deposit is
   * unsigned, as Activity shows it: its money never came in.
   */
  sign: "+" | typeof MINUS | ""
  /**
   * What it moves, at two to four decimals, floored, with its symbol: `0.50 ETH`, `<0.0001 ETH`.
   * Undefined on a buy whose quote and deposit are both unread.
   */
  figure: string | undefined
  /**
   * Its worth in dollars: what an order traded, else the amount at the price. Undefined while that
   * is unread.
   */
  usd: string | undefined
  /** Which figure a running order takes from its quote: what a buy lands, or what a sale does. */
  estimate?: "figure" | "usd"
}

/** Where `item` stands, and what it moves of the asset; undefined for an item of another kind. */
function rowOf(
  item: FeedItem,
  decimals: number,
): (Pick<AssetActivityRow, "kind" | "status"> & { units: bigint; since: number }) | undefined {
  if (item.kind === "deposit") {
    const { record } = item
    return {
      kind: "deposit",
      status:
        record.phase === "failed" || record.phase === "recoverable"
          ? "failed"
          : record.phase === "recovered"
          ? "recovered"
          : item.pending
          ? "pending"
          : "done",
      units: depositUnits(record, decimals),
      since: record.startTime,
    }
  }
  if (item.kind === "withdrawal") {
    const { record } = item
    return {
      kind: "withdraw",
      status: record.phase === "failed" ? "failed" : item.pending ? "pending" : "done",
      units: rescale(
        record.rawAmount === undefined
          ? parseUnits(record.amount, record.tokenDecimals)
          : BigInt(record.rawAmount),
        record.tokenDecimals,
        decimals,
      ),
      since: record.startTime,
    }
  }
  return undefined
}

const ORDER_ROW_STATUS = {
  open: "pending",
  unrun: "unrun",
  done: "done",
  recovered: "failed",
  failed: "failed",
  stranded: "failed",
} as const

/**
 * A trade's row. A buy brings the asset in for the dollars it burned, and a sale burns the asset for
 * dollars: what lands is the deposit, or the quote until the route has run. A running order
 * arrives after what its legs still take, else its usual time from its start; past that, soon.
 */
function orderRow(
  item: MoveItem,
  asset: { decimals: number; symbol: string },
  eta: SavingsMoveEta | undefined,
  now: number,
): AssetActivityRow {
  const { move } = item
  const side = tradeSide(move.direction)
  const status = ORDER_ROW_STATUS[orderStatus(move, item.state)]
  const landed = move.deposit?.amount ?? move.quote?.conversionOut
  const quoted = move.deposit === undefined && landed !== undefined && status === "pending"
  const units = side === "buy" ? landed : move.amount
  const dollars = side === "buy" ? move.amount : landed
  const usual = move.startTime + USUAL_ORDER_MS
  const at = eta ? now + eta.seconds * 1000 : usual > now ? usual : undefined
  return {
    item,
    kind: side,
    status,
    ts: item.ts,
    ...(status === "pending" ? { arriving: { at } } : {}),
    sign: side === "buy" ? "+" : MINUS,
    figure:
      units === undefined ? undefined : assetFigure(units, asset.decimals, asset.symbol, PLACES),
    usd: dollars === undefined ? undefined : usdAtomicFloor(dollars),
    ...(quoted ? { estimate: side === "buy" ? ("figure" as const) : ("usd" as const) } : {}),
  }
}

/**
 * An investing asset's activity rows from the feed `items` that move it, those still running or
 * waiting on its owner first, then the newest; at most `limit`. `orderEta` times a running order.
 */
export function selectAssetActivity({
  items,
  asset,
  price,
  grid,
  now,
  limit,
  orderEta,
}: {
  items: readonly FeedItem[]
  asset: { decimals: number; symbol: string }
  price: Pick<AssetPrice, "usd"> | undefined
  grid: ArrivalGrid | undefined
  now: number
  limit: number
  orderEta: (item: MoveItem) => SavingsMoveEta | undefined
}): AssetActivityRow[] {
  const rows = items.flatMap((item): AssetActivityRow[] => {
    if (item.kind === "move") return item.trade ? [orderRow(item, asset, orderEta(item), now)] : []
    const row = rowOf(item, asset.decimals)
    if (!row) return []
    const { kind, status, units, since } = row
    return [
      {
        item,
        kind,
        status,
        ts: item.ts,
        ...(status === "pending" && kind === "deposit"
          ? { arriving: { at: arrivalAhead(grid, since, now) } }
          : {}),
        sign: status === "recovered" ? "" : kind === "deposit" ? "+" : MINUS,
        figure: assetFigure(units, asset.decimals, asset.symbol, PLACES),
        usd: unitsUsd(units, asset.decimals, price),
      },
    ]
  })
  const running = (row: AssetActivityRow) =>
    row.status === "pending" || row.status === "unrun" ? 0 : 1
  return rows.sort((a, b) => running(a) - running(b) || b.ts - a.ts).slice(0, limit)
}
