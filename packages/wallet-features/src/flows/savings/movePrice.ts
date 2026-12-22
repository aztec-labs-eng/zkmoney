import {
  assetUsd,
  WalletError,
  type MoveQuote,
  type MoveQuotes,
  type QueryEntry,
  type QueryFactory,
  type MoveDirection,
  type VaultSwapQuotes,
} from "@obsidion/front-core/headless"
import { tipsOf } from "../../savings/moveFee"

export interface SheetQuote {
  amount: bigint
  value: bigint
  net: bigint
  fee: bigint
  quote: MoveQuote
}

export function sheetQuote(
  direction: MoveDirection,
  amount: bigint,
  quote: MoveQuote,
  assetDecimals: number,
): SheetQuote {
  const usd = (assets: bigint) => assetUsd(assets, { assetDecimals })
  const value = direction === "in" ? amount : usd(quote.burnOut ?? quote.expectedOut)
  const net = direction === "in" ? usd(quote.conversionOut) : quote.conversionOut
  return { amount, value, net, fee: value - net, quote }
}

export function vaultSwapSheetQuote(
  amount: bigint,
  value: bigint,
  quote: MoveQuote,
  assetDecimals: number,
): SheetQuote {
  const net = assetUsd(quote.conversionOut, { assetDecimals })
  return { amount, value, net, fee: value - net, quote }
}

export interface MovePriceRequest {
  line: string
  direction: MoveDirection
  burn: bigint
  feeOnTop: boolean
  assetDecimals: number
  into?: { line: string; value?: bigint }
  requote?: bigint
}

export interface MoveQuoteReads {
  moveQuote: MoveQuotes | null
  vaultSwapQuote: VaultSwapQuotes | null
}

export type MovePrices = (request: MovePriceRequest) => QueryEntry<SheetQuote>

export function movePrices(query: QueryFactory, quotes: MoveQuoteReads): MovePrices {
  return query<[MovePriceRequest], SheetQuote>("savingsMovePrice", {
    load: (request, signal) => priceMove(quotes, request, signal),
    stale: 0,
  })
}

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
