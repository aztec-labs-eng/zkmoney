/** The request landing's states: a signed-in payer's hand-off, and an accountless payer's panel. */
import type { PayProblem } from "../../requests/payProblem"
import type { AccountlessResolveResult } from "./accountlessRequest"

/**
 * A signed-in payer's landing: checking until it hands off to the send screen, why it can't, or the
 * paid page of a payment this device already said it made another way.
 */
export type SignedInLanding =
  | { kind: "checking" }
  /** `remind` is saying the claim again. */
  | { kind: "paid"; claim: Claim; remind?: Report }
  | { kind: "problem"; problem: PayProblem }
  /** The checks failed for a reason that isn't the request's. */
  | { kind: "failed" }

export type SignedInLandingEvent =
  | { type: "problem"; problem: PayProblem }
  | { type: "failed" }
  | { type: "claimed"; claim: Claim }
  | { type: "reminding" }
  | { type: "remindFailed"; error: unknown }
  | { type: "reminded"; claim: Claim }

export function signedInLandingTransition(
  s: SignedInLanding,
  e: SignedInLandingEvent,
): SignedInLanding {
  if (s.kind === "paid") {
    if (e.type === "reminding")
      return s.remind?.kind === "sending" ? s : { ...s, remind: { kind: "sending" } }
    if (s.remind?.kind !== "sending") return s
    if (e.type === "remindFailed") return { ...s, remind: { kind: "failed", error: e.error } }
    if (e.type === "reminded") return { kind: "paid", claim: e.claim }
    return s
  }
  if (s.kind !== "checking") return s
  if (e.type === "claimed") return { kind: "paid", claim: e.claim }
  return e.type === "problem" ? { kind: "problem", problem: e.problem } : { kind: "failed" }
}

/** An accountless payer's panel: the payee's address resolved for the request, or why not. */
export type AccountlessPanel =
  | { kind: "loading" }
  | { kind: "problem"; problem: PayProblem }
  | { kind: "resolved"; result: AccountlessResolveResult }
  /** `final`: a registry refusal the payer can't retry, which the view words. */
  | { kind: "error"; final?: unknown }

export type AccountlessPanelEvent =
  /** A resolve starts. A requote keeps the last quote on screen, so an open pay sheet stays open. */
  { type: "resolving" } | { type: "settled"; panel: AccountlessPanel }

/** Telling the requester the payer paid another way: `failed` holds why the last try didn't. */
export type Report = { kind: "idle" } | { kind: "sending" } | { kind: "failed"; error: unknown }

/** The payer's word that they paid by the requester's way `method`, last said at `at`. */
export type Claim = { method: number; at: number }

/**
 * An accountless payer's way through the requester's own ways to be paid: the ways, one way's page
 * with the payer telling the requester they paid by it, and the page once the requester heard.
 */
export type RequestWay =
  | { step: "ways" }
  | { step: "method"; method: number; report: Report }
  /** The requester was told: `claim` is what the payer said, and `remind` is saying it again. */
  | { step: "sent"; claim: Claim; remind?: Report }

export type RequestWayEvent =
  | { type: "method"; method: number }
  | { type: "back" }
  | { type: "reporting" }
  | { type: "reportFailed"; error: unknown }
  | { type: "reported"; claim: Claim }
  /** This device told the requester earlier: the link opens on it sent. */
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
