import type { Address } from "viem"
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import type { BridgeInQuote, BridgeInQuoteRequest } from "@obsidion/front-core/headless"
import { bridgeBelowFee } from "./bridgeChains"
import type { BridgeInStart } from "../../deposit/depositStart"

export type BridgeInStep = "amount" | "chain" | "token" | "progress" | "status"

export type BridgeInFailure = "unreachable" | "capacity" | "fee-changed"

export interface BridgeInAmount {
  text: string
  side: "from" | "to"
  maxed: boolean
}

export interface QuoteRefusal {
  code: ErrorCode
  below?: { amount: bigint; fee: bigint }
}

export type HeldQuote =
  | { key: string; answer: BridgeInQuote; refusal?: undefined }
  | { key: string; answer?: undefined; refusal: QuoteRefusal }

export interface BridgeInState {
  step: BridgeInStep
  chain?: number
  token?: string
  amount: BridgeInAmount
  quote?: HeldQuote
  held?: { origin: string; quote: BridgeInQuote }
  rate?: { origin: string; quote: BridgeInQuote }
  repriced: boolean
  reviewing: boolean
  sending: boolean
  sentFrom?: Address
  sent?: string
  failure?: BridgeInFailure
}

export type BridgeInEvent =
  | { type: "go"; step: BridgeInStep }
  | { type: "typed"; side: "from" | "to"; text: string; maxed?: boolean }
  | { type: "chain"; chain: number; token?: string }
  | { type: "token"; token: string }
  | { type: "priced"; key: string; origin: string; quote: BridgeInQuote; reviewed?: boolean }
  | { type: "refused"; key: string; refusal: QuoteRefusal }
  | { type: "reviewing"; on: boolean }
  | { type: "reviewed"; key: string; origin: string; quote: BridgeInQuote; fits: boolean }
  | { type: "sending"; from: Address }
  | { type: "repriced"; key: string; quote: BridgeInQuote }
  | { type: "sent"; id: string }
  | { type: "stopped"; failure?: BridgeInFailure }
  | { type: "depositor" }

export function bridgeInStart(
  start: BridgeInStart | undefined,
  {
    chain,
    token,
    carried,
    fixed,
  }: {
    chain?: number
    token?: string
    carried?: { amount: string; side: "from" | "to" }
    fixed?: string
  },
): BridgeInState {
  return {
    step: start?.step ?? "amount",
    chain,
    token,
    amount: {
      text: fixed ?? carried?.amount ?? "",
      side: fixed === undefined ? carried?.side ?? "from" : "from",
      maxed: false,
    },
    repriced: false,
    reviewing: false,
    sending: start?.sending ?? false,
    sent: start?.sent,
  }
}

export function bridgeInTransition(s: BridgeInState, e: BridgeInEvent): BridgeInState {
  switch (e.type) {
    case "go":
      return { ...s, step: e.step }
    case "typed":
      return {
        ...s,
        amount: { text: e.text, side: e.side, maxed: e.maxed ?? false },
        rate: e.side === "to" ? s.held : undefined,
        failure: undefined,
      }
    case "chain":
      return { ...s, chain: e.chain, token: e.token ?? s.token, step: "token" }
    case "token":
      return { ...s, token: e.token, step: "amount" }
    case "priced":
      return {
        ...s,
        quote: { key: e.key, answer: e.quote },
        held: { origin: e.origin, quote: e.quote },
        ...rateFor(s, e),
      }
    case "refused":
      return { ...s, quote: { key: e.key, refusal: e.refusal } }
    case "reviewing":
      return { ...s, reviewing: e.on, ...(e.on && { repriced: false }) }
    case "reviewed":
      return {
        ...s,
        reviewing: false,
        quote: { key: e.key, answer: e.quote },
        held: { origin: e.origin, quote: e.quote },
        ...rateFor(s, e),
        step: e.fits ? "progress" : s.step,
      }
    case "sending":
      return { ...s, sending: true, sentFrom: e.from, repriced: false, failure: undefined }
    case "repriced":
      return { ...s, quote: { key: e.key, answer: e.quote }, repriced: true }
    case "sent":
      return { ...s, sent: e.id, step: "status" }
    case "stopped":
      return {
        ...s,
        sending: false,
        failure: e.failure,
        sentFrom: s.sent ? s.sentFrom : undefined,
        ...(e.failure === "capacity" && !s.sent && { step: "amount" }),
      }
    case "depositor":
      return s.step === "progress" && !s.sending && !s.sent ? { ...s, step: "amount" } : s
  }
}

const rateFor = (s: BridgeInState, e: { origin: string; quote: BridgeInQuote }) =>
  s.amount.side === "to" && s.rate?.origin !== e.origin
    ? { rate: { origin: e.origin, quote: e.quote } }
    : {}

export const bridgeQuoteKey = (r: BridgeInQuoteRequest) =>
  [
    r.originChainId,
    r.inputToken,
    r.destinationChainId,
    r.outputToken,
    r.inputAmount !== undefined ? `in:${r.inputAmount}` : `out:${r.outputAmount}`,
    r.depositor,
    r.recipient,
  ].join(":")

export function quoteRefusal(e: unknown): QuoteRefusal {
  const below = bridgeBelowFee(e)
  return {
    code: e instanceof WalletError ? e.code : "bridge.quoteFailed",
    ...(below && { below }),
  }
}
