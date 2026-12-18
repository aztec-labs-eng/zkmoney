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
