import type { PayProblem } from "../../requests/payProblem"
import type { AccountlessResolveResult } from "./accountlessRequest"

export type SignedInLanding =
  | { kind: "checking" }
  | { kind: "problem"; problem: PayProblem }
  | { kind: "failed" }

export type SignedInLandingEvent = { type: "problem"; problem: PayProblem } | { type: "failed" }

export function signedInLandingTransition(
  s: SignedInLanding,
  e: SignedInLandingEvent,
): SignedInLanding {
  if (s.kind !== "checking") return s
  return e.type === "problem" ? { kind: "problem", problem: e.problem } : { kind: "failed" }
}

export type AccountlessPanel =
  | { kind: "loading" }
  | { kind: "problem"; problem: PayProblem }
  | { kind: "resolved"; result: AccountlessResolveResult }
  | { kind: "error"; final?: unknown }

export type AccountlessPanelEvent =
  | { type: "resolving" }
  | { type: "settled"; panel: AccountlessPanel }

export type Report = { kind: "idle" } | { kind: "sending" } | { kind: "failed"; error: unknown }

export type Claim = { method: number; at: number }

export type RequestWay =
  | { step: "ways" }
  | { step: "method"; method: number; report: Report }
  | { step: "sent"; claim: Claim; remind?: Report }

export type RequestWayEvent =
  | { type: "method"; method: number }
  | { type: "back" }
  | { type: "reporting" }
  | { type: "reportFailed"; error: unknown }
  | { type: "reported"; claim: Claim }
  | { type: "claimed"; claim: Claim }
  | { type: "reminding" }
  | { type: "remindFailed"; error: unknown }
  | { type: "reminded"; claim: Claim }

export function requestWayTransition(s: RequestWay, e: RequestWayEvent): RequestWay {
  switch (e.type) {
    case "method":
      return s.step === "ways" ? { step: "method", method: e.method, report: { kind: "idle" } } : s
    case "back":
      return s.step === "method" && s.report.kind !== "sending" ? { step: "ways" } : s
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
        ? { step: "sent", claim: e.claim }
        : s
    case "claimed":
      return s.step === "ways" ? { step: "sent", claim: e.claim } : s
    case "reminding":
      return s.step === "sent" && s.remind?.kind !== "sending"
        ? { ...s, remind: { kind: "sending" } }
        : s
    case "remindFailed":
      return s.step === "sent" && s.remind?.kind === "sending"
        ? { ...s, remind: { kind: "failed", error: e.error } }
        : s
    case "reminded":
      return s.step === "sent" && s.remind?.kind === "sending"
        ? { step: "sent", claim: e.claim }
        : s
  }
}

export function accountlessPanelTransition(
  s: AccountlessPanel,
  e: AccountlessPanelEvent,
): AccountlessPanel {
  if (e.type === "settled") return e.panel
  return s.kind === "resolved" ? s : { kind: "loading" }
}
