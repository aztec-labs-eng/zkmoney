import type { Lookup } from "@obsidion/front-core/headless"

export interface InvestWithdrawQuote {
  amount: bigint
  networkFee: bigint
  relayerFloor: bigint
  protocolFee: bigint
  receives: bigint
}

export const investWithdrawFee = (
  quote: Pick<InvestWithdrawQuote, "networkFee" | "protocolFee">,
): bigint => quote.networkFee + quote.protocolFee

export interface InvestWithdrawRequest {
  asset: string
  amount: bigint
  recipient: string
}

export const investWithdrawMax = (units: bigint | undefined, cap: bigint): bigint | undefined =>
  units === undefined ? undefined : units > cap ? cap : units

export type InvestWithdrawProblem =
  | { kind: "overspent" }
  | { kind: "limit" }
  | { kind: "fee"; fee?: bigint }
  | { kind: "unquoted" }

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

export interface InvestWithdrawState {
  phase: "form" | "review" | "working"
  requoted?: boolean
}

export type InvestWithdrawEvent =
  | { type: "review" }
  | { type: "back" }
  | { type: "confirm" }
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
