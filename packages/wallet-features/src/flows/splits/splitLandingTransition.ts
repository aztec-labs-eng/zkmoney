import type { RequestInlinePacket, Split } from "@obsidion/front-core/headless"
import type { PayProblem } from "../../requests/payProblem"
import type { AccountlessResolveResult } from "../requests/accountlessRequest"
import type { Claim, Report } from "../requests/requestLandingTransition"
import { splitPicker, type SentShare } from "./splitLanding"

export type CryptoPay = { attempt: number } & (
  | { kind: "preparing" }
  | { kind: "problem"; problem: PayProblem }
  | { kind: "failed"; error?: unknown; final?: boolean }
  | { kind: "ready"; packet: RequestInlinePacket; result: AccountlessResolveResult; paid?: boolean }
)

export type SplitLanding =
  | { step: "pick"; picked?: number; checking?: true; restoring?: true }
  | { step: "route"; share: number; crypto?: CryptoPay }
  | { step: "account"; share: number }
  | { step: "method"; share: number; method: number; report: Report }
  | { step: "paid"; share: number; claim?: Claim; remind?: Report }
  | { step: "pay"; share: number }

export type SplitLandingEvent =
  | { type: "pick"; share: number }
  | { type: "continue"; share: number }
  | { type: "back" }
  | { type: "crypto"; attempt: number }
  | { type: "cryptoSettled"; crypto: CryptoPay }
  | { type: "cryptoPaid" }
  | { type: "cryptoClosed" }
  | { type: "zkMoney" }
  | { type: "method"; method: number }
  | { type: "reporting" }
  | { type: "reportFailed"; error: unknown }
  | { type: "reported"; claim: Claim }
  | { type: "claimed"; share: number; claim: Claim }
  | { type: "restored" }
  | { type: "reminding" }
  | { type: "remindFailed"; error: unknown }
  | { type: "reminded"; claim: Claim }

export function splitLandingTransition(s: SplitLanding, e: SplitLandingEvent): SplitLanding {
  switch (e.type) {
    case "pick":
      return s.step === "pick"
        ? { step: "pick", picked: e.share, ...(s.restoring && { restoring: true as const }) }
        : s
    case "continue":
      return s.step === "pick" ? { step: "route", share: e.share } : s
    case "back":
      if (s.step === "route") return { step: "pick", picked: s.share }
      if (s.step === "account") return { step: "route", share: s.share }
      if (s.step === "method" && s.report.kind !== "sending")
        return { step: "route", share: s.share }
      return s
    case "crypto":
      if (s.step !== "route") return s
      return {
        ...s,
        crypto:
          s.crypto?.kind === "ready"
            ? { ...s.crypto, attempt: e.attempt }
            : { attempt: e.attempt, kind: "preparing" },
      }
    case "cryptoSettled":
      return s.step === "route" && s.crypto?.attempt === e.crypto.attempt
        ? { ...s, crypto: e.crypto }
        : s
    case "cryptoPaid":
      return s.step === "route" && s.crypto?.kind === "ready"
        ? { ...s, crypto: { ...s.crypto, paid: true } }
        : s
    case "cryptoClosed":
      if (s.step !== "route") return s
      if (s.crypto?.kind === "ready" && s.crypto.paid) return { step: "paid", share: s.share }
      return { step: "route", share: s.share }
    case "zkMoney":
      return s.step === "route" ? { step: "account", share: s.share } : s
    case "method":
      return s.step === "route"
        ? { step: "method", share: s.share, method: e.method, report: { kind: "idle" } }
        : s
    case "reporting":
      return s.step === "method" && s.report.kind !== "sending"
        ? { ...s, report: { kind: "sending" } }
        : s
    case "reportFailed":
      return s.step === "method" && s.report.kind === "sending"
        ? { ...s, report: { kind: "failed", error: e.error } }
        : s
    case "reported":
      return s.step === "method" && s.report.kind === "sending"
        ? { step: "paid", share: s.share, claim: e.claim }
        : s
    case "restored":
      return s.step === "pick" && s.restoring
        ? { step: "pick", ...(s.picked !== undefined && { picked: s.picked }) }
        : s
    case "claimed":
      return s.step === "pick" || (s.step === "route" && !s.crypto)
        ? { step: "paid", share: e.share, claim: e.claim }
        : s
    case "reminding":
      return s.step === "paid" && s.claim && s.remind?.kind !== "sending"
        ? { ...s, remind: { kind: "sending" } }
        : s
    case "remindFailed":
      return s.step === "paid" && s.remind?.kind === "sending"
        ? { ...s, remind: { kind: "failed", error: e.error } }
        : s
    case "reminded":
      return s.step === "paid" && s.remind?.kind === "sending"
        ? { step: "paid", share: s.share, claim: e.claim }
        : s
  }
}

export function splitLandingStep(
  s: SplitLanding,
  split: Split,
  account?: { payer?: string; sent: SentShare },
): SplitLanding {
  if (s.step === "paid") return s
  if (s.step === "pick") {
    if (!account) {
      const { place } = splitPicker(split)
      return place === undefined ? s : { step: "route", share: place }
    }
    if (account.sent === undefined || s.restoring) return { ...s, checking: true }
    if (account.sent !== null && !split.cancelled) return { step: "pay", share: account.sent }
    const { own, place, chosen } = splitPicker(split, account.payer, s.picked)
    const named = split.shares.some((sh) => "tag" in sh.payer && sh.payer.tag === account.payer)
    const taken = own || (place !== undefined && !named)
    return taken && chosen !== undefined ? { step: "pay", share: chosen } : s
  }
  if (s.step === "route" && s.crypto?.kind === "ready" && s.crypto.paid) return s
  return split.cancelled || split.shares[s.share]?.state !== "owed"
    ? splitLandingStep({ step: "pick" }, split, account)
    : s
}
