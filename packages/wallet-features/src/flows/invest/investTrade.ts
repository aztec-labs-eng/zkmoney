import {
  savingsMoveStatus,
  type Lookup,
  type MoveDirection,
  type MoveQuote,
  type MoveRecord,
  type MoveState,
  type SavingsMoveEta,
} from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import { assetFigure, usdAtomicFloor } from "../../format"
import copy from "../../invest/InvestOrders/InvestOrders.copy"
import { savingsEtaCopy } from "../../savings/savingsEta"
import { shortL1Addr } from "../l1Address"

/** `buy`: dollars from the Wallet for the asset. `sell`: the asset for dollars to the Wallet. */
export type TradeSide = "buy" | "sell"

/** A buy is a move into the asset from its base, and a sale a move out to it. */
export const TRADE_DIRECTION: Readonly<Record<TradeSide, MoveDirection>> = {
  buy: "in",
  sell: "out",
}

export const tradeSide = (direction: MoveDirection): TradeSide =>
  direction === "in" ? "buy" : "sell"

/** A trade the sheet prices: the asset, which way, and what it burns. */
export interface InvestTradeRequest {
  asset: string
  direction: MoveDirection
  amount: bigint
}

/** `1` for 100 basis points, `0.5` for 50: a slippage as the percent a sentence names. */
export function slippagePercent(bps: number): string {
  const hundredths = String(bps % 100)
    .padStart(2, "0")
    .replace(/0+$/, "")
  return `${Math.floor(bps / 100)}${hundredths ? `.${hundredths}` : ""}`
}

/** Why a trade cannot go as typed. `fee`: the fee left nothing of the amount. */
export type InvestTradeProblem =
  | { kind: "overspent" }
  | { kind: "limit" }
  | { kind: "fee"; fee?: bigint }
  | { kind: "unquoted" }

/**
 * The first problem a trade of `amount` has: more than `available`, what the source balance
 * holds, more than `cap`, the most one burn from the source bridge takes, a fee that leaves
 * nothing, or a quote that failed. `cap` unread limits nothing: the burn checks it again.
 */
export function selectInvestTradeProblem(
  input: { amount: bigint | undefined; available: bigint | undefined; cap: bigint | undefined },
  quote: Lookup<MoveQuote>,
  tipsOf: (error: unknown) => bigint | undefined,
): InvestTradeProblem | undefined {
  const { amount, available, cap } = input
  if (amount === undefined) return undefined
  if (available !== undefined && amount > available) return { kind: "overspent" }
  if (cap !== undefined && amount > cap) return { kind: "limit" }
  if (quote.status !== "failed") return undefined
  const fee = tipsOf(quote.error)
  return fee === undefined ? { kind: "unquoted" } : { kind: "fee", fee }
}

/** What one order's row says, on Invest and in Activity. */
export interface InvestOrderRow {
  side: TradeSide
  title: string
  /** What the order waits on, how long it still takes, or how it ended. */
  detail: string
  /** Set while the order waits for the price: the words that lead `detail`. */
  waiting?: string
  /** What the order lands, signed, or what it burned while nothing has landed. */
  amount: string
  /** What the order burned, beside what it lands. */
  spent?: string
  /** Whether the order still runs. */
  open: boolean
}

/**
 * One order's row. A buy lands the asset for dollars, and a sale dollars for the asset: until the
 * route has run the row shows the quote, then what the deposit landed. An order that waits, failed
 * or was sent back shows what it burned. `percent`: the trade's slippage, as a sentence names it.
 */
export function investOrderRow({
  move,
  state,
  asset,
  eta,
  percent,
}: {
  move: Pick<MoveRecord, "phase" | "direction" | "amount" | "quote" | "deposit" | "recoveredTo">
  state: MoveState
  asset: { symbol: string; decimals: number }
  eta?: SavingsMoveEta
  percent?: string
}): InvestOrderRow {
  const side = tradeSide(move.direction)
  const { symbol } = asset
  const units = (amount: bigint) => assetFigure(amount, asset.decimals, symbol)
  const burned = side === "buy" ? usdAtomicFloor(move.amount) : units(move.amount)
  const lands = move.deposit?.amount ?? move.quote?.conversionOut
  const landed =
    lands === undefined ? undefined : side === "buy" ? units(lands) : usdAtomicFloor(lands)
  const credit =
    landed === undefined
      ? { amount: burned }
      : { amount: fmt(copy.credit, { amount: landed }), spent: burned }
  const status = savingsMoveStatus(move, state)
  switch (status?.kind) {
    case undefined:
      return {
        side,
        title: fmt(copy.done[side], { symbol }),
        detail: copy.finished,
        ...credit,
        open: false,
      }
    case "moving":
      return {
        side,
        title: fmt(copy.open[side], { symbol }),
        detail: eta ? savingsEtaCopy(eta) : copy.usual,
        ...credit,
        open: true,
      }
    case "delayed":
      return {
        side,
        title: fmt(copy.open[side], { symbol }),
        waiting: copy.waiting,
        detail: fmt(copy.waitingBody, { symbol, percent: percent ?? "1" }),
        amount: burned,
        open: true,
      }
    case "recovered":
      return {
        side,
        title: fmt(copy.undone[side], { symbol }),
        detail: move.recoveredTo
          ? fmt(copy.recovered, { amount: burned, address: shortL1Addr(move.recoveredTo) })
          : copy.finished,
        amount: burned,
        open: false,
      }
    case "failed":
      return {
        side,
        title: fmt(copy.undone[side], { symbol }),
        detail: copy.failed,
        amount: burned,
        open: false,
      }
    case "stranded":
      return {
        side,
        title: fmt(copy.undone[side], { symbol }),
        detail: copy.stranded,
        amount: burned,
        open: false,
      }
  }
}
