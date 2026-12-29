/**
 * A payer's way through a split's link: pick a share, pick a way to pay, pay it. With an account
 * the share goes on to be paid from the balance.
 */
import type { RequestInlinePacket, Split } from "@obsidion/front-core/headless"
import type { PayProblem } from "../../requests/payProblem"
import type { AccountlessResolveResult } from "../requests/accountlessRequest"
import type { Claim, Report } from "../requests/requestLandingTransition"
import { splitPicker, type SentShare } from "./splitLanding"

/**
 * Paying by crypto wallet. Each attempt resolves an address and tells the requester of it before
 * the pay sheet shows it; `failed` holds the error when one was raised, `final` when trying again
 * can't help. `paid`: the sheet saw the payment confirm.
 */
export type CryptoPay = { attempt: number } & (
  | { kind: "preparing" }
  | { kind: "problem"; problem: PayProblem }
  | { kind: "failed"; error?: unknown; final?: boolean }
  | { kind: "ready"; packet: RequestInlinePacket; result: AccountlessResolveResult; paid?: boolean }
)

export type SplitLanding =
  /**
   * `checking` while a signed-in payer's sends are unknown, and `restoring` while this device's
   * paid claims are: nothing goes on to be paid yet.
   */
  | { step: "pick"; picked?: number; checking?: true; restoring?: true }
  /** The ways to pay share `share`, with the crypto wallet's pay sheet when `crypto` is set. */
  | { step: "route"; share: number; crypto?: CryptoPay }
  /** Paying with zk.money: an account first. */
  | { step: "account"; share: number }
  /** Paying share `share` by the requester's way `method`. */
  | { step: "method"; share: number; method: number; report: Report }
  /**
   * Share `share` paid. `claim`: the payer said they paid it another way, and the requester
   * confirms it; `remind` is saying it again.
   */
  | { step: "paid"; share: number; claim?: Claim; remind?: Report }
  /**
   * The list took share `share` for a signed-in payer without asking, so they go on to pay it from
   * their balance, in Home's pay sheet.
   */
  | { step: "pay"; share: number }

export type SplitLandingEvent =
  | { type: "pick"; share: number }
  | { type: "continue"; share: number }
  | { type: "back" }
  /** Attempt `attempt` starts. A requote keeps the last address on the open sheet. */
  | { type: "crypto"; attempt: number }
  | { type: "cryptoSettled"; crypto: CryptoPay }
  | { type: "cryptoPaid" }
  | { type: "cryptoClosed" }
  | { type: "zkMoney" }
  | { type: "method"; method: number }
  | { type: "reporting" }
  | { type: "reportFailed"; error: unknown }
  | { type: "reported"; claim: Claim }
  /** This device said earlier that it paid share `share`: the link opens on it paid. */
  | { type: "claimed"; share: number; claim: Claim }
  /** This device said it paid none of the split's shares. */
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

/**
 * The step a payer is on as the split now reads. A share nobody owes any more, because someone paid
 * it or the requester cancelled the split, goes back to the shares, which say so. A payer whose own
 * crypto payment confirmed keeps its sheet, and the paid page stays. With `account`, the signed-in
 * payer goes straight on to pay a share the list takes without asking: their own, or the open place
 * where the list names nobody and never named them. Without one, a payer goes straight on to the open
 * place's ways to pay where the list names nobody and every open place asks the same amount. A payer who already `sent` a share of the split
 * goes back to that share, whose sheet shows it paid. While their sends are unknown, the list stays,
 * `checking`, and nothing goes on to be paid.
 */
export function splitLandingStep(
  s: SplitLanding,
  split: Split,
  account?: { payer?: string; sent: SentShare },
): SplitLanding {
  if (s.step === "paid") return s
  if (s.step === "pick") {
    if (!account) {
      // A visitor where the list names nobody pays the open place: its ways to pay, unasked.
      const { place } = splitPicker(split)
      return place === undefined ? s : { step: "route", share: place }
    }
    if (account.sent === undefined || s.restoring) return { ...s, checking: true }
    if (account.sent !== null && !split.cancelled) return { step: "pay", share: account.sent }
    const { own, place, chosen } = splitPicker(split, account.payer, s.picked)
    // A payer whose own share reads paid is asked before paying anyone else's place.
    const named = split.shares.some((sh) => "tag" in sh.payer && sh.payer.tag === account.payer)
    const taken = own || (place !== undefined && !named)
    return taken && chosen !== undefined ? { step: "pay", share: chosen } : s
  }
  if (s.step === "route" && s.crypto?.kind === "ready" && s.crypto.paid) return s
  return split.cancelled || split.shares[s.share]?.state !== "owed"
    ? splitLandingStep({ step: "pick" }, split, account)
    : s
}
