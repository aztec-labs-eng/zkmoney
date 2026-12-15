import {
  savingsMoveStatus,
  type Lookup,
  type MoveDirection,
  type MoveQuote,
  type MoveRecord,
  type MoveState,
  type SavingsMoveEta,
} from "@obsidion/front-core/headless"
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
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

/**
 * The most one buy burns: the Wallet bridge's limit per burn, up to the public withdrawal limit,
 * which the burn holds every withdrawal to at a dollar a token. `cap` unread leaves the public one.
 */
export function buyCap(cap: bigint | undefined): bigint {
  const publicLimit = BigInt(PUBLIC_TX_LIMIT_USD) * 10n ** BigInt(DEFAULT_DECIMALS)
  return cap !== undefined && cap < publicLimit ? cap : publicLimit
}

/** What a trade can take: what its source holds, the most one burn takes, and Max. */
export interface InvestTradeLimits {
  /** The Wallet's dollars for a buy, the asset for a sale; undefined until read. */
  available?: bigint
  cap: bigint
  /** The lower of `available` and `cap`; undefined until `available` is read. */
  max?: bigint
}

/**
 * A trade sheet's limits. A buy spends the Wallet's dollars, read this session, up to `buyCap` of
 * the Wallet bridge's limit; a sale spends the asset's `units`, up to its bridge's limit.
 */
export function selectInvestTradeLimits(input: {
  side: TradeSide
  wallet: { read: boolean; atomic: bigint | undefined }
  walletCap: bigint | undefined
  units: bigint | undefined
  assetCap: bigint
}): InvestTradeLimits {
  const { side, wallet, walletCap, units, assetCap } = input
  const available = side === "buy" ? (wallet.read ? wallet.atomic ?? 0n : undefined) : units
  const cap = side === "buy" ? buyCap(walletCap) : assetCap
  const max = available === undefined ? undefined : available > cap ? cap : available
  return {
    ...(available === undefined ? {} : { available }),
    cap,
    ...(max === undefined ? {} : { max }),
  }
}

/**
 * The trade a typed `amount` asks to price: none until the amount is above zero, within what the
 * source holds once read, and within the cap.
 */
export function selectInvestTradeRequest(
  asset: string,
  side: TradeSide,
  amount: bigint | undefined,
  { available, cap }: InvestTradeLimits,
): InvestTradeRequest | undefined {
  if (amount === undefined || amount <= 0n || available === undefined) return undefined
  if (amount > available || amount > cap) return undefined
  return { asset, direction: TRADE_DIRECTION[side], amount }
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
  /** How long the order still takes, why it has not run, or how it ended. */
  detail: string
  /** What the order burned. */
  burned: string
  /** What the order lands, unsigned: its deposit, or its quote while `estimate`. */
  landed?: string
  /** `landed` is the quote: the route has not run. */
  estimate?: true
  /** What the row shows: `landed` as a credit or an estimate, else `burned`. */
  amount: string
  /** Whether the order still runs. */
  open: boolean
}

/**
 * One order's row. A buy lands the asset for dollars, and a sale dollars for the asset: until the
 * route has run the row estimates what it lands from the quote, then credits what the deposit
 * landed. An order that has not run, failed or was sent back shows what it burned.
 */
export function investOrderRow({
  move,
  state,
  asset,
  eta,
}: {
  move: Pick<MoveRecord, "phase" | "direction" | "amount" | "quote" | "deposit" | "recoveredTo">
  state: MoveState
  asset: { symbol: string; decimals: number }
  eta?: SavingsMoveEta
}): InvestOrderRow {
  const side = tradeSide(move.direction)
  const { symbol } = asset
  const units = (amount: bigint) => assetFigure(amount, asset.decimals, symbol)
  const figure = side === "buy" ? units : usdAtomicFloor
  const burned = side === "buy" ? usdAtomicFloor(move.amount) : units(move.amount)
  const deposited = move.deposit?.amount
  const quoted = move.quote?.conversionOut
  const lands =
    deposited !== undefined
      ? { landed: figure(deposited), amount: fmt(copy.credit, { amount: figure(deposited) }) }
      : quoted !== undefined
      ? {
          landed: figure(quoted),
          estimate: true as const,
          amount: fmt(copy.estimate, { amount: figure(quoted) }),
        }
      : { amount: burned }
  const row = (title: string, detail: string, open: boolean, landing = false) => ({
    side,
    title,
    detail,
    burned,
    ...(landing ? lands : { amount: burned }),
    open,
  })
  const status = savingsMoveStatus(move, state)
  switch (status?.kind) {
    case undefined:
      return row(fmt(copy.done[side], { symbol }), copy.finished, false, true)
    case "moving":
      return row(
        fmt(copy.open[side], { symbol }),
        eta ? savingsEtaCopy(eta) : copy.usual,
        true,
        true,
      )
    case "delayed":
      return row(fmt(copy.open[side], { symbol }), copy.unrun, true)
    case "recovered":
      return row(
        fmt(copy.undone[side], { symbol }),
        move.recoveredTo
          ? fmt(copy.recovered, { amount: burned, address: shortL1Addr(move.recoveredTo) })
          : copy.finished,
        false,
      )
    case "failed":
      return row(fmt(copy.undone[side], { symbol }), copy.failed, false)
    case "stranded":
      return row(fmt(copy.undone[side], { symbol }), copy.stranded, false)
  }
}
