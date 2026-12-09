/** The request landing's states: a signed-in payer's hand-off, and an accountless payer's panel. */
import type { PayProblem } from "../../requests/payProblem"
import type { AccountlessResolveResult } from "./accountlessRequest"

/** A signed-in payer's landing: checking until it hands off to the send screen, or why it can't. */
export type SignedInLanding =
  | { kind: "checking" }
  | { kind: "problem"; problem: PayProblem }
  /** The checks failed for a reason that isn't the request's. */
  | { kind: "failed" }

export type SignedInLandingEvent = { type: "problem"; problem: PayProblem } | { type: "failed" }

export function signedInLandingTransition(
  s: SignedInLanding,
  e: SignedInLandingEvent,
): SignedInLanding {
  if (s.kind !== "checking") return s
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

export function accountlessPanelTransition(
  s: AccountlessPanel,
  e: AccountlessPanelEvent,
): AccountlessPanel {
  if (e.type === "settled") return e.panel
  return s.kind === "resolved" ? s : { kind: "loading" }
}
