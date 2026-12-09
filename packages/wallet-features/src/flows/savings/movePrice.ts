import {
  assetUsd,
  WalletError,
  type MoveQuote,
  type MoveQuotes,
  type QueryEntry,
  type QueryFactory,
  type SavingsDirection,
  type VaultSwapQuotes,
} from "@obsidion/front-core/headless"
import { tipsOf } from "../../savings/moveFee"

/** A move's quote as the sheet shows it, in DAI: what leaves the source, what lands, the fee. */
export interface SheetQuote {
  /** What the source burns: DAI moving in, shares moving out. */
  amount: bigint
  value: bigint
  net: bigint
  fee: bigint
  quote: MoveQuote
}

/** `assetDecimals`: the vault's asset's, which the quote's vault side is in. */
export function sheetQuote(
  direction: SavingsDirection,
  amount: bigint,
  quote: MoveQuote,
  assetDecimals: number,
): SheetQuote {
  const usd = (assets: bigint) => assetUsd(assets, { assetDecimals })
  const value = direction === "in" ? amount : usd(quote.burnOut ?? quote.expectedOut)
  const net = direction === "in" ? usd(quote.conversionOut) : quote.conversionOut
  return { amount, value, net, fee: value - net, quote }
}

/**
 * A swap's quote as the sheet shows it: `value`, the shares' worth, leaves; what the destination
 * takes in, in its asset of `assetDecimals`, lands.
 */
export function vaultSwapSheetQuote(
  amount: bigint,
  value: bigint,
  quote: MoveQuote,
  assetDecimals: number,
): SheetQuote {
  const net = assetUsd(quote.conversionOut, { assetDecimals })
  return { amount, value, net, fee: value - net, quote }
}

/** A move the sheet prices: its route, what it burns, and whether the fee comes on top. */
export interface MovePriceRequest {
  /** The line the burn leaves. */
  line: string
  direction: SavingsDirection
  /** What the source burns: DAI moving in, shares moving out. */
  burn: bigint
  /** A move in pays its fee on top, so Savings receives the burn. */
  feeOnTop: boolean
  /** The vault's asset's decimals, which the quote's vault side is in. */
  assetDecimals: number
  /** A swap's destination line, and what its burn is worth in dollars once its source is priced. */
  into?: { line: string; value?: bigint }
  /**
   * A burn the rail refused at a changed quote, priced again as it stands: a fee on top isn't
   * burned again, so the review shows the move it confirmed landing less.
   */
  requote?: bigint
}

/** The rail quotes a price reads; null for a visitor. */
export interface MoveQuoteReads {
  moveQuote: MoveQuotes | null
  vaultSwapQuote: VaultSwapQuotes | null
}

export type MovePrices = (request: MovePriceRequest) => QueryEntry<SheetQuote>

/**
 * What a move costs and lands as the sheet shows it, priced on the rail's quotes. Each read prices
 * it again, so a price is never older than the rail quotes it reads, which keep their own bound.
 */
export function movePrices(query: QueryFactory, quotes: MoveQuoteReads): MovePrices {
  return query<[MovePriceRequest], SheetQuote>("savingsMovePrice", {
    load: (request, signal) => priceMove(quotes, request, signal),
    stale: 0,
  })
}

/**
 * Prices the burn. With the fee on top it burns the shortfall too, until what lands reaches the
 * burn; fees can move between quotes, so it gives up after four.
 */
export async function priceMove(
  { moveQuote, vaultSwapQuote }: MoveQuoteReads,
  { line, direction, burn, feeOnTop, assetDecimals, into, requote }: MovePriceRequest,
  signal?: AbortSignal,
): Promise<SheetQuote> {
  const quoteOf = async (amount: bigint) => {
    if (into) {
      if (!vaultSwapQuote || into.value === undefined)
        throw new WalletError("invariant", "a swap without its quote or its source's price")
      const quote = await vaultSwapQuote(line, into.line, amount).read(signal)
      return vaultSwapSheetQuote(amount, into.value, quote, assetDecimals)
    }
    if (!moveQuote) throw new WalletError("invariant", "a move without Savings")
    const quote = await moveQuote(line, direction, amount).read(signal)
    return sheetQuote(direction, amount, quote, assetDecimals)
  }
  if (requote !== undefined) return quoteOf(requote)
  if (!feeOnTop) return quoteOf(burn)
  let gross = burn
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const result = await quoteOf(gross)
      if (result.net >= burn) return result
      gross += burn - result.net
    } catch (err) {
      const tips = tipsOf(err)
      if (tips === undefined) throw err
      gross = burn + tips
    }
  }
  throw new WalletError("savings.feeUnsettled")
}
