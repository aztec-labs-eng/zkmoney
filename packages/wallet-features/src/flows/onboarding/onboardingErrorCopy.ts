import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import {
  accountServiceRefusal,
  isClaimAttemptsExhausted,
  isClaimConflict,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { isNameTaken, isTicketLinkSpent } from "./tagClaim"

const OTHER_VERSION_LINK =
  "Couldn't finish signup with this payment. Its link was made with another version of the app."
const TICKET_RETRY_SOON =
  "Couldn't finish signup with this payment right now. Try again in a moment."

/**
 * The golden ticket's refusals in words a payer can act on: the service's, by the `error` it
 * answers, and the circuit's, by the assert `registration.ticketUnproven` names.
 */
const TICKET_REFUSALS: [string, string][] = [
  ["escrow class is not a paylink", OTHER_VERSION_LINK],
  ["ticket_class_unreviewed", OTHER_VERSION_LINK],
  ["ticket_classes_unavailable", TICKET_RETRY_SOON],
  // The chain moved past the proof's root; a fresh proof reads a newer one.
  ["ticket_root_stale", TICKET_RETRY_SOON],
  ["ticket_root_mismatch", TICKET_RETRY_SOON],
  ["ticket_spent", "Couldn't finish signup with this payment. Its free tag was already used."],
  ["ticket_invalid", "Couldn't finish signup with this payment. Its free tag check didn't pass."],
  ["ticket_owner_mismatch", "Couldn't finish signup with this payment. Try again."],
  // Reached after the witness reads passed: the leaf is wrong, not late, so a retry fails too.
  [
    "paylink note is not under the root",
    "Couldn't finish signup with this payment. Its link can't be proven to waive the tag price.",
  ],
  [
    "paylink amount below threshold",
    "Couldn't finish signup with this payment. It's below the amount that waives the tag price.",
  ],
  [
    "paylink token mismatch",
    "Couldn't finish signup with this payment. It's in a token that can't waive the tag price.",
  ],
]

/** The refusals of the payment itself, which the claim's words lay on the payment, not the tag. */
const PAYMENT_REFUSALS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "registration.ticketRefused",
  "registration.ticketBelowThreshold",
  "registration.ticketCannotCover",
  "registration.fundingUncovered",
])

/** What refused a golden ticket: the service's `error`, or the circuit's assert. */
const ticketRefusal = (err: unknown): string =>
  accountServiceRefusal(err)?.error ??
  (err instanceof WalletError && err.code === "registration.ticketUnproven"
    ? err.data?.assert ?? ""
    : "")

const clearsAt = (untilSeconds: number | undefined, nowMs: number): string => {
  const untilMs = untilSeconds === undefined ? NaN : untilSeconds * 1000
  if (!(untilMs > nowMs)) return "within an hour"
  return `at ${new Date(untilMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
}

/**
 * The signup's failures in words, over the front's words for an error and its record of a passkey
 * written before one.
 */
export function onboardingErrors(platform: Pick<WalletPlatform, "errors" | "passkey" | "now">) {
  /** The first line of the error's words; none when its code has none. */
  const errorSummary = (err: unknown): string =>
    (platform.errors.words(err) ?? "").split("\n")[0]!.trim().replace(/\.$/, "")

  const withCause = (lead: string, err: unknown): string => {
    const cause = errorSummary(err)
    return `${lead}${cause ? `. ${cause}` : ""}. Try again.`
  }

  const passkeyErrorMessage = (err: unknown): string => {
    if (err instanceof Error && err.name === "NotAllowedError") {
      // A closed follow-up prompt comes after the passkey was written, so only a closed first prompt
      // may say nothing was created.
      return platform.passkey.written(err)
        ? "The passkey prompt was closed before it finished. Try again when you're ready."
        : "The passkey prompt was closed before it finished. Nothing was created. Try again when you're ready."
    }
    return withCause("Couldn't create your passkey", err)
  }

  const enterErrorMessage = (err: unknown): string => {
    if (err instanceof Error && err.name === "NotAllowedError") {
      return "The passkey prompt was closed before it finished. Try again when you're ready."
    }
    return withCause("Couldn't enter with your passkey", err)
  }

  /** `tag` is the name the claim was for, `until` the reservation deadline in seconds. */
  const claimErrorMessage = (
    err: unknown,
    hints: { tag?: string; until?: number; nowMs?: number } = {},
  ): string => {
    const { tag, until, nowMs = platform.now() } = hints
    // The name gate refused, and which refusal it was decides where the user goes: retrying the same
    // tag reaches the same answer, so the copy sends them to the field rather than to a retry.
    // Each refusal leads somewhere different, so each says what it is rather than "couldn't claim".
    if (isNameTaken(err)) return platform.errors.message(err)
    // A claim or refund spent the link: no retry redeems its ticket.
    if (isTicketLinkSpent(err)) return platform.errors.message(err)
    // The attempts budget is per (device, name) and outlives the reservation, so retrying is futile.
    if (isClaimAttemptsExhausted(err)) {
      const on = tag ? ` on @${tag}` : ""
      return `This device has used up its claim attempts${on}. Pick a different tag to carry on.`
    }
    if (isClaimConflict(err)) {
      return `Couldn't claim your tag. An earlier reservation for it is still active under a different account. It clears ${clearsAt(
        until,
        nowMs,
      )}. Try again after that.`
    }
    // The link's note is not where the witness needs it yet (sync, prune, reorg): nothing was
    // spent, and the same claim can run again.
    if ((err as { retryable?: unknown })?.retryable === true) {
      return withCause("Your payment isn't visible on the network yet. Try again in a moment", err)
    }
    const refused = ticketRefusal(err)
    const refusal = refused && TICKET_REFUSALS.find(([key]) => refused.includes(key))
    if (refusal) return refusal[1]
    // A circuit assert the claim has no words for.
    if (refused === "unnamed") {
      return "Couldn't claim your tag. Your payment couldn't be proven. Try again."
    }
    if (err instanceof WalletError && PAYMENT_REFUSALS.has(err.code)) {
      return withCause("Couldn't finish signup with this payment", err)
    }
    return withCause("Couldn't claim your tag", err)
  }

  return { passkeyErrorMessage, enterErrorMessage, claimErrorMessage }
}
