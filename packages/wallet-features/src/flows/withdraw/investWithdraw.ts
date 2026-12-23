import { isAddress } from "viem"
import { WalletError, type AssetPrice, type Lookup } from "@obsidion/front-core/headless"
import type { AcrossOutToken } from "@obsidion/sdk"
import { fmt } from "../../fmt"
import { assetFigure } from "../../format"
import copy from "../../withdraw/investWithdraw.copy"
import { unitsUsd } from "../token/unitsUsd"

/**
 * What a withdrawal of an investing asset costs, in the asset's base units, and pays, in the
 * output's.
 */
export interface InvestWithdrawQuote {
  /** What the balance burns. */
  amount: bigint
  /** The network fee: the tip of the relayer that releases the burn, taken out of it. */
  networkFee: bigint
  /** The least tip the relayer takes now. The network fee holds a margin over it. */
  relayerFloor: bigint
  /** The protocol fee the release pays the deployment's fee jar, taken out of the burn. */
  protocolFee: bigint
  /** What Across keeps of a withdrawal to another chain, at the quote's rate; 0 on Ethereum. */
  bridgeFee: bigint
  /** What the recipient gets, in `output`'s base units. */
  receives: bigint
  /** What lands: ETH, or USDC or USDT swapped from the asset ahead of Across. */
  output: { token: AcrossOutToken; decimals: number }
  /** The deposit the burn makes to another chain, in Across's input token. Absent on Ethereum. */
  across?: {
    /** What Across keeps. */
    fee: bigint
    /** What the swap ahead of Across returns at least; the deposit itself when no swap runs. */
    conversionMinOut: bigint
    /** What the recipient gets at the swap's floor, in `output`'s base units. */
    minReceived: bigint
  }
}

/** Everything a withdrawal costs: the network fee, the protocol fee and the bridge fee. */
export const investWithdrawFee = (
  quote: Pick<InvestWithdrawQuote, "networkFee" | "protocolFee" | "bridgeFee">,
): bigint => quote.networkFee + quote.protocolFee + quote.bridgeFee

/** A withdrawal the sheet prices: the asset, what it burns, who is paid, on which chain, as what. */
export interface InvestWithdrawRequest {
  asset: string
  amount: bigint
  recipient: string
  chainId: number
  /** ETH on Ethereum; any token the chain's Across routes land on another. */
  token: AcrossOutToken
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
  chainId: number
  token: AcrossOutToken
}): InvestWithdrawRequest | undefined {
  const { asset, amount, units, cap, recipient, chainId, token } = input
  if (!recipient || amount === undefined || amount <= 0n) return undefined
  if (amount > (units ?? 0n) || amount > cap) return undefined
  return { asset, amount, recipient, chainId, token }
}

/**
 * Why a withdrawal cannot go as typed. `fee`: the fees left nothing of the amount. `range`: the
 * bridge takes no less than `least`, or no more than `most`.
 */
export type InvestWithdrawProblem =
  | { kind: "overspent" }
  | { kind: "limit" }
  | { kind: "fee"; fee?: bigint }
  | { kind: "range"; least?: bigint; most?: bigint }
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
  const range = bridgeRange(quote.error)
  if (range) return { kind: "range", ...range }
  const fee = tipsOf(quote.error)
  return fee === undefined ? { kind: "unquoted" } : { kind: "fee", fee }
}

/** The burn a bridge's refusal of the amount names as the nearest one it takes. */
function bridgeRange(error: unknown): { least?: bigint; most?: bigint } | undefined {
  if (!(error instanceof WalletError) || error.code !== "withdraw.bridgeOutOfRange")
    return undefined
  const { least, most } = (error.data ?? {}) as { least?: string; most?: string }
  if (least !== undefined) return { least: BigInt(least) }
  if (most !== undefined) return { most: BigInt(most) }
  return undefined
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
  figures: ReturnType<typeof investFigures>
  /** The withdrawal lands on Ethereum, where a failed quote means the address refused ETH. */
  onEthereum: boolean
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
      : problem?.kind === "range"
      ? problem.least !== undefined
        ? fmt(copy.bridgeLeast, { least: figure(problem.least) })
        : fmt(copy.bridgeMost, { most: figure(problem.most) })
      : problem?.kind === "unquoted"
      ? input.onEthereum
        ? copy.unquoted
        : copy.unquotedBridge
      : undefined)
  const fee = {
    label: copy.fee,
    value: priced(quoted && investWithdrawFee(quoted)),
    ...(quoted && (quoted.protocolFee || quoted.bridgeFee)
      ? {
          rows: [
            { label: copy.feeBreakdown.network, value: priced(quoted.networkFee) },
            ...(quoted.bridgeFee
              ? [{ label: copy.feeBreakdown.bridge, value: priced(quoted.bridgeFee) }]
              : []),
            ...(quoted.protocolFee
              ? [{ label: copy.feeBreakdown.protocol, value: priced(quoted.protocolFee) }]
              : []),
          ],
        }
      : {}),
  }
  // ETH is the asset's own unit, priced as it is; USDC and USDT read as dollars already.
  const receives = {
    label: copy.receives,
    value:
      quoted && quoted.output.token !== "ETH"
        ? assetFigure(quoted.receives, quoted.output.decimals, quoted.output.token)
        : priced(quoted?.receives),
  }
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
