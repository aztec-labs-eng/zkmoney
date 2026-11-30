import type { EngineFailure, LinkClaim } from "@obsidion/mobile-engine/protocol"
import { holdsNext, sheetBeat, type EnginePayment, type SheetBeat } from "../payment/payment.ts"

/** What the claim sheet shows of the paylink the page holds. */
export type ClaimStep =
  /** The page looks the link up, or reads its escrow. */
  | { kind: "reading" }
  /** The page can't read the link, or it is an email-locked one, which the wallet no longer claims. */
  | { kind: "refused"; reason: NonNullable<LinkClaim["refused"]> }
  /** Someone claimed it, or its sender cancelled it. */
  | { kind: "taken" }
  /** Its window closed, or it was made before an upgrade. */
  | { kind: "gone"; reason: "expired" | "retired" }
  /** It can be claimed once the chain opens its window, in the block due at `opensAt`. */
  | { kind: "waiting"; opensAt: number }
  /** The page checks when its window opens, and Claim waits for it. */
  | { kind: "checking" }
  /** The reads missed when its window opens: Try again reads it again. */
  | { kind: "unread" }
  /**
   * Claim, to the account signed in. `waitsForLast`: Claim waits for the last payment to land,
   * since the page runs one at a time.
   */
  | { kind: "ready"; waitsForLast: boolean }
  /** Log in as the account the phone remembers, then Claim. */
  | { kind: "logIn" }
  /** No account on the phone: the browser claims it, when the link came from one. */
  | { kind: "noAccount" }
  | { kind: "claiming"; beat: SheetBeat }
  | { kind: "received" }
  /** The claim failed, and the money stayed in the link. */
  | { kind: "failed"; failure: EngineFailure }

export interface ClaimContext {
  /** The account's payment: the claim's beat while it runs. */
  payment: EnginePayment | undefined
  /** The phone remembers an account, which Log in opens. */
  remembered: boolean
  /** The sheet asked the page for a claim, and the page has not replied. */
  asking: boolean
  /** The reply to the sheet's last Claim, when the page refused it before it ran. */
  refusal?: EngineFailure
}

/** A closed passkey sheet claims nothing, and is no failure. */
const failed = (failure: EngineFailure | undefined) =>
  failure && failure.code !== "aborted" ? failure : undefined

/** A claim the node may hold: its payment's Operation says whether it landed. */
function sentClaim(payment: EnginePayment | undefined): ClaimStep {
  if (payment?.kind !== "claimPaylink") return { kind: "claiming", beat: "sending" }
  if (payment.step === "settled" && payment.inBlock) return { kind: "received" }
  if (payment.step === "failed") return { kind: "failed", failure: payment.failure }
  return { kind: "claiming", beat: sheetBeat(payment) }
}

/** The sheet's step for `view`, the `linkClaim` Store's value. */
export function claimStep(view: LinkClaim | undefined, context: ClaimContext): ClaimStep {
  if (!view) return { kind: "reading" }
  const { claim } = view
  if (claim?.state === "claimed") return { kind: "received" }
  if (claim?.state === "sent") return sentClaim(context.payment)
  if (claim?.state === "running" || context.asking) {
    const { payment } = context
    return {
      kind: "claiming",
      beat: payment?.kind === "claimPaylink" ? sheetBeat(payment) : "preparing",
    }
  }
  const failure = failed(claim?.state === "failed" ? claim.failure : context.refusal)
  if (failure) return { kind: "failed", failure }
  if (view.refused) return { kind: "refused", reason: view.refused }
  if (view.reading) return { kind: "reading" }
  if (view.status === "claimed") return { kind: "taken" }
  if (view.status !== "unclaimed") return { kind: "gone", reason: view.status }
  if (!view.signedIn) return { kind: context.remembered ? "logIn" : "noAccount" }
  if (view.noteMissed) return { kind: "unread" }
  if (view.open) return { kind: "ready", waitsForLast: holdsNext(context.payment) }
  if (view.opensAt !== undefined) return { kind: "waiting", opensAt: view.opensAt }
  return { kind: "checking" }
}
