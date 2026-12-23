// What a withdrawal of an investing asset as ETH costs and pays, and its burn, as the web's Invest
// withdraw sheet prices and sends it.
import { WalletError } from "@obsidion/core/errors"
import { decimalPlaces, isDecimalAmount, type AddressScreener } from "@obsidion/front-core/headless"
import {
  investWithdrawFee,
  investWithdrawMax,
  selectInvestWithdrawProblem,
  type InvestWithdrawProblem as Problem,
  type InvestWithdrawQuote as Quote,
} from "@obsidion/wallet-features/flows/withdraw/investWithdraw"
import {
  submitInvestWithdrawal,
  type InvestWithdrawQuotes,
  type InvestWithdrawSession,
} from "@obsidion/wallet-features/flows/withdraw/investWithdrawFlow"
import { assetFigure } from "@obsidion/wallet-features/format"
import { tipsOf } from "@obsidion/wallet-features/fees/refusedTips"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import type {
  EngineInvestLine,
  InvestWithdrawAsk,
  InvestWithdrawFigures,
  InvestWithdrawProblem,
  InvestWithdrawQuote,
  Sent,
} from "../protocol"

export interface InvestWithdrawDeps {
  session: InvestWithdrawSession & { investWithdrawQuote: InvestWithdrawQuotes }
  /** The asset's line as the `invest` Store shows it: its symbol, decimals and units held. */
  line(id: string): EngineInvestLine | undefined
}

/** The typed amount in base units; undefined while it is empty, not a number, or too precise. */
const typedUnits = (amount: string, decimals: number): bigint | undefined =>
  isDecimalAmount(amount) && decimalPlaces(amount) <= decimals
    ? parseUnits(amount, decimals)
    : undefined

const figuresOf = (quote: Quote): InvestWithdrawFigures => ({
  amount: quote.amount.toString(),
  networkFee: quote.networkFee.toString(),
  relayerFloor: quote.relayerFloor.toString(),
  protocolFee: quote.protocolFee.toString(),
  receives: quote.receives.toString(),
})

const quoteOf = (figures: InvestWithdrawFigures): Quote => ({
  amount: BigInt(figures.amount),
  networkFee: BigInt(figures.networkFee),
  relayerFloor: BigInt(figures.relayerFloor),
  protocolFee: BigInt(figures.protocolFee),
  receives: BigInt(figures.receives),
})

function lineOf(deps: InvestWithdrawDeps, id: string): EngineInvestLine {
  const line = deps.line(id)
  if (!line) throw new WalletError("invariant", `no investing asset ${id}`)
  return line
}

/**
 * What the sheet shows for `ask`: the most one withdrawal takes, the first problem the web's sheet
 * would show, and, once the address passes its checksum and the amount fits the units held, the
 * price of its release to the address. `addressInvalid` marks an address that fails its checksum,
 * whatever the amount. A price that fails is the web's `unquoted` problem, or `fee` when fees leave
 * nothing.
 */
export async function quoteInvestWithdrawal(
  deps: InvestWithdrawDeps,
  ask: InvestWithdrawAsk,
): Promise<InvestWithdrawQuote> {
  const { chain } = deps.session.page
  const { symbol, decimals, units: held } = lineOf(deps, ask.id)
  const asset = (await chain.spotAssets.read()).find(({ id }) => id === ask.id)
  if (!asset) throw new WalletError("invariant", `no investing asset ${ask.id}`)
  const cap = asset.txAmountCap
  const units = held === undefined ? undefined : BigInt(held)
  const max = investWithdrawMax(units, cap)
  const amount = typedUnits(ask.amount, decimals)
  const shown = (problem: Problem): InvestWithdrawProblem =>
    problem.kind === "fee"
      ? {
          kind: "fee",
          ...(problem.fee !== undefined && { feeText: assetFigure(problem.fee, decimals, symbol) }),
        }
      : problem
  const addressInvalid = !!ask.address && !isAddress(ask.address)
  const base = {
    limitText: assetFigure(cap, decimals, symbol),
    ...(max !== undefined && { max: formatUnits(max, decimals) }),
    ...(addressInvalid && { addressInvalid: true as const }),
  }
  const input = { amount, units, cap }
  const early = selectInvestWithdrawProblem(input, { status: "idle" }, tipsOf)
  if (early) return { ...base, problem: shown(early) }
  if (!amount || units === undefined || !ask.address || addressInvalid) return base
  const request = { asset: ask.id, amount, recipient: getAddress(ask.address) }
  try {
    const quote = await deps.session.investWithdrawQuote(request).read()
    return {
      ...base,
      figures: figuresOf(quote),
      amountText: assetFigure(quote.amount, decimals, symbol),
      feeText: assetFigure(investWithdrawFee(quote), decimals, symbol),
      receivesText: assetFigure(quote.receives, decimals, symbol),
    }
  } catch (error) {
    // As the web's sheet reads a failed price: the fees left nothing, or the address can't be paid.
    const problem = selectInvestWithdrawProblem(input, { status: "failed", error }, tipsOf)
    return { ...base, problem: shown(problem ?? { kind: "unquoted" }) }
  }
}

/**
 * Burns the reviewed amount for `address`, at the fees the sheet's review showed. Resolves once the
 * burn is sent, mined or not.
 */
export async function withdrawFromInvest(
  deps: InvestWithdrawDeps,
  screener: AddressScreener,
  { id, address, amount, reviewed }: InvestWithdrawAsk & { reviewed: InvestWithdrawFigures },
): Promise<Sent> {
  // viem's getAddress re-checksums a mistyped address rather than refusing it.
  if (!isAddress(address)) throw new WalletError("invariant", "the address fails its checksum")
  const { symbol, decimals } = lineOf(deps, id)
  const quote = quoteOf(reviewed)
  if (typedUnits(amount, decimals) !== quote.amount)
    throw new WalletError("invariant", "the review priced another amount")
  const request = { asset: id, amount: quote.amount, recipient: getAddress(address) }
  const quotes = deps.session.investWithdrawQuote
  const record = await submitInvestWithdrawal(
    { session: deps.session, screener, quotes },
    request,
    quote,
    symbol,
  )
  // The burn's hash is stamped when it is submitted.
  if (!record.l2TxHash) throw new WalletError("invariant", "the burn has no hash")
  return { txHash: record.l2TxHash }
}
