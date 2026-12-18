import type { Lookup } from "@obsidion/front-core/headless"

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
