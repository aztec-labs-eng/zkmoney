import { isAddress } from "viem"
import type { AssetPrice, Lookup } from "@obsidion/front-core/headless"
import { fmt } from "../../fmt"
import { assetFigure } from "../../format"
import copy from "../../withdraw/investWithdraw.copy"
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
  /** What the recipient gets. */
  receives: bigint
}

/** Everything a withdrawal costs: the network fee and the protocol fee. */
export const investWithdrawFee = (
  quote: Pick<InvestWithdrawQuote, "networkFee" | "protocolFee">,
): bigint => quote.networkFee + quote.protocolFee

/** A withdrawal the sheet prices: the asset, what it burns, and who is paid. */
export interface InvestWithdrawRequest {
  asset: string
  amount: bigint
  recipient: string
}

/** The most one withdrawal takes: the units held, up to the asset's limit per withdrawal. */
export const investWithdrawMax = (units: bigint | undefined, cap: bigint): bigint | undefined =>
  units === undefined ? undefined : units > cap ? cap : units

/** Which amount the person typed: what leaves, or what arrives. */
export type InvestWithdrawSide = "from" | "to"

/**
 * What a withdrawal burns for the amount typed on `side`. From is burned as typed. To is burned with
 * the fee on top, at `fee`, the fee its first quote named; until that quote answers, To is priced as
 * it is, to learn the fee, and `solving` holds the withdrawal back.
 */
export function selectInvestBurn(input: {
  side: InvestWithdrawSide
  typed: bigint | undefined
  fee: bigint | undefined
}): { burn: bigint | undefined; solving: boolean } {
  const { side, typed, fee } = input
  if (side === "from" || typed === undefined) return { burn: typed, solving: false }
  return fee === undefined ? { burn: typed, solving: true } : { burn: typed + fee, solving: false }
}

/**
 * The withdrawal to price: `amount` of `asset` when it is more than nothing, within the units held
 * and the limit per withdrawal, to a recipient that screening cleared. Undefined until all hold.
 */
export function selectInvestWithdrawRequest(input: {
  asset: string
  amount: bigint | undefined
  units: bigint | undefined
  cap: bigint
  /** Null until the address is valid and screening cleared it. */
  recipient: string | null
}): InvestWithdrawRequest | undefined {
  const { asset, amount, units, cap, recipient } = input
  if (!recipient || amount === undefined || amount <= 0n) return undefined
  if (amount > (units ?? 0n) || amount > cap) return undefined
  return { asset, amount, recipient }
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
 * How a withdrawal writes amounts of its asset: `figure` alone, `usd` its worth in dollars, and
 * `priced` the figure beside that worth. An unknown amount reads as no figure. `usd` is unset until
 * the amount and the price are known.
 */
export function investFigures(
  symbol: string,
  decimals: number,
  price: Pick<AssetPrice, "usd"> | undefined,
) {
  const figure = (atomic: bigint | undefined) =>
    atomic === undefined ? copy.noFigure : assetFigure(atomic, decimals, symbol)
  const usd = (atomic: bigint | undefined) =>
    atomic === undefined ? undefined : unitsUsd(atomic, decimals, price)
  const priced = (atomic: bigint | undefined) => {
    const worth = usd(atomic)
    return worth ? fmt(copy.priced, { amount: figure(atomic), usd: worth }) : figure(atomic)
  }
  return { figure, usd, priced }
}

/**
 * What From and To are worth in dollars. The typed side is priced at once. The other waits: To for
 * the quote, and From for the fee that a typed To burns on top.
 */
export function selectInvestWorth(input: {
  side: InvestWithdrawSide
  typed: bigint | undefined
  /** What {@link selectInvestBurn} answered for `typed`. */
  burn: bigint | undefined
  solving: boolean
  quoted: Pick<InvestWithdrawQuote, "receives"> | undefined
  usd: ReturnType<typeof investFigures>["usd"]
}): { fromUsd: string | undefined; toUsd: string | undefined } {
  const { side, typed, burn, solving, quoted, usd } = input
  return {
    fromUsd: solving ? undefined : usd(burn),
    toUsd: usd(side === "to" ? typed : quoted?.receives),
  }
}

/** Where screening stands on the address: `late` once it has waited past its patience. */
export interface InvestAddressScreening {
  status: "screening" | "compliant" | "blocked" | "error"
  late: boolean
}

/**
 * What a withdrawal's form and review say: the line under the address, the amount's problem, and
 * the Fee and You receive rows. `screenFailed`: screening could not answer, so the form offers a
 * retry. `checking`: screening has not answered yet, so the form waits without a line, and says why
 * only when its button is pressed.
 */
export function selectInvestWithdrawLines(input: {
  /** The address as typed. */
  address: string
  screening: InvestAddressScreening | undefined
  /** Why the typed amount is not a number of the asset. */
  typedError: string | undefined
  problem: InvestWithdrawProblem | undefined
  quoted: InvestWithdrawQuote | undefined
  cap: bigint | undefined
  figures: Pick<ReturnType<typeof investFigures>, "figure" | "priced">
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
      : undefined
  const checking = status === "screening" && !screenFailed
  const problemLine =
    input.typedError ??
    (problem?.kind === "overspent"
      ? copy.overspent
      : problem?.kind === "limit"
      ? fmt(copy.limit, { limit: figure(input.cap) })
      : problem?.kind === "fee"
      ? problem.fee === undefined
        ? copy.feeOverAmount
        : fmt(copy.feeNotCovered, { fee: figure(problem.fee) })
      : problem?.kind === "unquoted"
      ? copy.unquoted
      : undefined)
  const fee = {
    label: copy.fee,
    value: priced(quoted && investWithdrawFee(quoted)),
    ...(quoted?.protocolFee
      ? {
          rows: [
            { label: copy.feeBreakdown.network, value: priced(quoted.networkFee) },
            { label: copy.feeBreakdown.protocol, value: priced(quoted.protocolFee) },
          ],
        }
      : {}),
  }
  const receives = { label: copy.receives, value: priced(quoted?.receives) }
  return { screenFailed, checking, addressLine, problemLine, fee, receives }
}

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
