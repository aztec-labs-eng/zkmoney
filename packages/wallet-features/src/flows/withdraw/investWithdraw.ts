import { isAddress } from "viem"
import type { AssetPrice, Lookup } from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import { assetFigure } from "../../format"
import copy from "../../withdraw/investWithdraw.copy"
import quoteCopy from "../../withdraw/withdrawQuote.copy"
import { unitsUsd } from "../token/unitsUsd"

/** What a withdrawal of an investing asset as ETH costs and pays, in the asset's base units. */
export interface InvestWithdrawQuote {
  /** What the balance burns. */
  amount: bigint
  /** The network fee: the tip of the relayer that releases the burn, taken out of it. */
  networkFee: bigint
  /** The least tip the relayer takes now. The network fee holds a margin over it. */
  relayerFloor: bigint
  /** The protocol fee the release pays the deployment's fee jar, taken out of the burn. */
  protocolFee: bigint
  /** The Faster tip the burn pays its checkpoint's first prover, taken out of the burn. */
  proverTip: bigint
  /** What the recipient gets. */
  receives: bigint
}

/** Everything a withdrawal costs: the network fee, the protocol fee and the Faster tip. */
export const investWithdrawFee = (
  quote: Pick<InvestWithdrawQuote, "networkFee" | "protocolFee" | "proverTip">,
): bigint => quote.networkFee + quote.protocolFee + quote.proverTip

/** A withdrawal the sheet prices: the asset, what it burns, who is paid, and the Faster tip. */
export interface InvestWithdrawRequest {
  asset: string
  amount: bigint
  recipient: string
  proverTip: bigint
}

/** The most one withdrawal takes: the units held, up to the asset's limit per withdrawal. */
export const investWithdrawMax = (units: bigint | undefined, cap: bigint): bigint | undefined =>
  units === undefined ? undefined : units > cap ? cap : units

/**
 * The withdrawal to price: `amount` of `asset` when it is more than nothing, within the units held
 * and the limit per withdrawal, to a recipient that screening cleared, with the chosen tip.
 * Undefined until all hold.
 */
export function selectInvestWithdrawRequest(input: {
  asset: string
  amount: bigint | undefined
  units: bigint | undefined
  cap: bigint
  /** Null until the address is valid and screening cleared it. */
  recipient: string | null
  proverTip: bigint
}): InvestWithdrawRequest | undefined {
  const { asset, amount, units, cap, recipient, proverTip } = input
  if (!recipient || amount === undefined || amount <= 0n) return undefined
  if (amount > (units ?? 0n) || amount > cap) return undefined
  return { asset, amount, recipient, proverTip }
}

/**
 * Whether `amount` pays Faster's `tip` on top of the network fee and the protocol fee: the quote's
 * fees once one answers, or the fees a quote that left nothing named. Unknown until either is read.
 */
export function selectInvestFasterCovers(
  amount: bigint | undefined,
  quote: Lookup<InvestWithdrawQuote>,
  tipsOf: (error: unknown) => bigint | undefined,
  tip: bigint | undefined,
): boolean | undefined {
  if (amount === undefined || tip === undefined) return undefined
  const fees =
    quote.status === "answered"
      ? quote.value.networkFee + quote.value.protocolFee
      : quote.status === "failed"
      ? tipsOf(quote.error)
      : undefined
  return fees === undefined ? undefined : amount > fees + tip
}

/** Why a withdrawal cannot go as typed. `fee`: the fees left nothing of the amount. */
export type InvestWithdrawProblem =
  | { kind: "overspent" }
  | { kind: "limit" }
  | { kind: "fee"; fee?: bigint }
  | { kind: "unquoted" }

/**
 * The first problem a withdrawal of `amount` has: more than the balance holds, more than one
 * withdrawal takes, a fee that leaves nothing, or a quote that failed, as it does for an address
 * that cannot take ETH.
 */
export function selectInvestWithdrawProblem(
  input: { amount: bigint | undefined; units: bigint | undefined; cap: bigint },
  quote: Lookup<InvestWithdrawQuote>,
  tipsOf: (error: unknown) => bigint | undefined,
): InvestWithdrawProblem | undefined {
  const { amount, units, cap } = input
  if (amount === undefined) return undefined
  if (units !== undefined && amount > units) return { kind: "overspent" }
  if (amount > cap) return { kind: "limit" }
  if (quote.status !== "failed") return undefined
  const fee = tipsOf(quote.error)
  return fee === undefined ? { kind: "unquoted" } : { kind: "fee", fee }
}

/**
 * How a withdrawal writes amounts of its asset: `figure` alone, and `priced` beside its worth in
 * dollars once the price is read. An unknown amount reads as no figure.
 */
export function investFigures(
  symbol: string,
  decimals: number,
  price: Pick<AssetPrice, "usd"> | undefined,
) {
  const figure = (atomic: bigint | undefined) =>
    atomic === undefined ? copy.noFigure : assetFigure(atomic, decimals, symbol)
  const priced = (atomic: bigint | undefined) => {
    const usd = atomic === undefined ? undefined : unitsUsd(atomic, decimals, price)
    return usd ? fmt(copy.priced, { amount: figure(atomic), usd }) : figure(atomic)
  }
  return { figure, priced }
}

/** Where screening stands on the address: `late` once it has waited past its patience. */
export interface InvestAddressScreening {
  status: "screening" | "compliant" | "blocked" | "error"
  late: boolean
}

/**
 * What a withdrawal's form and review say: the line under the address, the amount's problem, and
 * the Fee and You receive rows. `screenFailed`: screening could not answer, so the form offers a
 * retry.
 */
export function selectInvestWithdrawLines(input: {
  /** The address as typed. */
  address: string
  screening: InvestAddressScreening | undefined
  /** Why the typed amount is not a number of the asset. */
  typedError: string | undefined
  problem: InvestWithdrawProblem | undefined
  quoted: InvestWithdrawQuote | undefined
  units: bigint | undefined
  cap: bigint | undefined
  /** The asset's symbol, which a failed quote names. */
  symbol: string
  figures: ReturnType<typeof investFigures>
}) {
  const { screening, problem, quoted, figures } = input
  const { figure, priced } = figures
  const typed = input.address.trim()
  const status = screening?.status
  const screenFailed = status === "error" || (status === "screening" && !!screening?.late)
  const addressLine =
    typed && !isAddress(typed)
      ? copy.address.invalid
      : status === "blocked"
      ? copy.address.blocked
      : screenFailed
      ? copy.address.unchecked
      : status === "screening"
      ? copy.address.checking
      : undefined
  const problemLine =
    input.typedError ??
    (problem?.kind === "overspent"
      ? fmt(copy.overspent, { available: figure(input.units) })
      : problem?.kind === "limit"
      ? fmt(copy.limit, { limit: figure(input.cap) })
      : problem?.kind === "fee"
      ? problem.fee === undefined
        ? copy.feeOverAmount
        : fmt(copy.feeNotCovered, { fee: figure(problem.fee) })
      : problem?.kind === "unquoted"
      ? fmt(copy.unquoted, { symbol: input.symbol })
      : undefined)
  const fee = {
    label: copy.fee,
    value: priced(quoted && investWithdrawFee(quoted)),
    ...(quoted?.protocolFee
      ? { note: fmt(quoteCopy.protocolFee, { fee: priced(quoted.protocolFee) }) }
      : {}),
  }
  const receives = { label: copy.receives, value: priced(quoted?.receives) }
  return { screenFailed, addressLine, problemLine, fee, receives }
}

/**
 * Whether the review says the fees went up: the burn stopped on a moved quote, or the Faster tip
 * frozen at the review no longer fits the amount on a fresh quote.
 */
export const selectInvestReviewRequoted = (
  requoted: boolean | undefined,
  frozenTip: bigint,
  covers: boolean | undefined,
): boolean => !!requoted || (frozenTip > 0n && covers === false)

/** The sheet's step: the form, the review of a quoted withdrawal, or the burn being sent. */
export interface InvestWithdrawState {
  phase: "form" | "review" | "working"
  /** The fee rose past the reviewed quote, so nothing was sent: the review shows the new one. */
  requoted?: boolean
}

export type InvestWithdrawEvent =
  | { type: "review" }
  | { type: "back" }
  | { type: "confirm" }
  /** The burn did not go out. */
  | { type: "stopped"; requoted?: boolean }

export function investWithdrawTransition(
  state: InvestWithdrawState,
  event: InvestWithdrawEvent,
): InvestWithdrawState {
  switch (event.type) {
    case "review":
      return state.phase === "form" ? { phase: "review" } : state
    case "back":
      return state.phase === "review" ? { phase: "form" } : state
    case "confirm":
      return state.phase === "review" ? { phase: "working" } : state
    case "stopped":
      return state.phase === "working"
        ? { phase: "review", ...(event.requoted ? { requoted: true } : {}) }
        : state
  }
}
