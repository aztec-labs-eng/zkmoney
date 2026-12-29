import { testErrors } from "../../support/errors"
import { describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/front-core"
import errorWords from "@obsidion/wallet-features/errorCatalog.copy"
import { onboardingErrors } from "@obsidion/wallet-features/flows/onboarding/onboardingErrorCopy"
import { browserHost } from "../../../src/app/browserHost"
import { currentSession } from "../../../src/session/currentSession"
import { testAnalytics } from "../../support/analytics"

const { claimErrorMessage, passkeyErrorMessage } = onboardingErrors({
  ...browserHost(currentSession(), testAnalytics(), testErrors().report),
  now: () => Date.now(),
})

const SERVER_MESSAGE = "a still-live NameClaim binds this device/name to another address"
/** An account-service refusal as the client throws it: the body's `error` is its detail. */
const refusal = (status: number, body: { error?: string; reason?: string }, detail = body.error) =>
  new WalletError("accountService.refused", detail, { data: { status: String(status), ...body } })

const conflict = refusal(409, { error: SERVER_MESSAGE, reason: "claim_conflict" })

describe("passkeyErrorMessage", () => {
  it("offers the retry without the text of an error whose code has no words", () => {
    expect(passkeyErrorMessage(new Error("NetworkError when attempting to fetch resource."))).toBe(
      "Couldn't create your passkey. Try again.",
    )
  })
})

describe("claimErrorMessage", () => {
  it("a retryable witness failure says the payment is not visible yet, and invites a retry", () => {
    const err = Object.assign(
      new Error("The link's note is not under block 12. Try again after the next block."),
      {
        name: "GoldenTicketWitnessError",
        retryable: true,
      },
    )
    expect(claimErrorMessage(err)).toContain("isn't visible on the network yet")
  })

  it("tells a visitor whose link was spent mid-signup what happened, never to wait and retry", () => {
    const spent = claimErrorMessage(
      new WalletError("registration.ticketLinkSpent", "claimed or refunded in block 42"),
    )
    const retryable = claimErrorMessage(Object.assign(new Error("late"), { retryable: true }))

    expect(spent).toBe(errorWords["registration.ticketLinkSpent"])
    expect(spent).not.toBe(retryable)
    expect(spent).not.toContain("42")
  })

  it("tells the three name refusals apart, and none of them borrows the conflict's deadline", () => {
    const registered = claimErrorMessage(
      new WalletError("name.registered", undefined, { data: { handle: "satoshi" } }),
    )
    const reserved = claimErrorMessage(
      new WalletError("name.reserved", undefined, { data: { handle: "satoshi" } }),
    )
    const blocked = claimErrorMessage(
      new WalletError("name.blocked", undefined, { data: { handle: "admin" } }),
    )

    expect(registered).toContain("already belongs to an account")
    expect(reserved).toContain("another account's signup")
    expect(blocked).toContain("can't be used")
    expect(new Set([registered, reserved, blocked]).size).toBe(3)
    // A reservation carries no deadline, and retrying the same tag reaches the same refusal.
    for (const message of [registered, reserved, blocked]) {
      expect(message).not.toContain("It clears")
      expect(message).not.toMatch(/Try again/)
      expect(message).toContain("different tag")
    }
  })

  it("says when a claim conflict clears instead of asking for an immediate retry", () => {
    const nowMs = Date.UTC(2026, 8, 1, 12, 0, 0)
    const until = Math.floor(nowMs / 1000) + 1800
    const time = new Date(until * 1000).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })

    const message = claimErrorMessage(conflict, { until, nowMs })

    expect(message).toContain(`It clears at ${time}.`)
    expect(message).toMatch(/Try again after that\.$/)
    expect(message).not.toMatch(/\. Try again\.$/)
    expect(message).not.toContain(SERVER_MESSAGE)
  })

  it("falls back to the validity window when the deadline is unknown or already past", () => {
    const nowMs = Date.UTC(2026, 8, 1, 12, 0, 0)
    expect(claimErrorMessage(conflict, { nowMs })).toContain("It clears within an hour.")
    expect(claimErrorMessage(conflict, { until: Math.floor(nowMs / 1000) - 60, nowMs })).toContain(
      "It clears within an hour.",
    )
    expect(claimErrorMessage(conflict, { until: Number.NaN, nowMs })).toContain(
      "It clears within an hour.",
    )
  })

  it("names the tag whose attempts budget is spent instead of inviting a retry", () => {
    const spent = refusal(429, { reason: "claim_attempts_exhausted" }, "no attempts left")

    expect(claimErrorMessage(spent, { tag: "taga" })).toBe(
      "This device has used up its claim attempts on @taga. Pick a different tag to carry on.",
    )
  })

  it("keeps the retry lead for every other failure, and never shows the error's own text", () => {
    expect(claimErrorMessage(new Error("boom"))).toBe("Couldn't claim your tag. Try again.")
    const inflight = refusal(409, { reason: "claim_inflight" }, "in flight")
    expect(claimErrorMessage(inflight, { until: 1 })).toBe("Couldn't claim your tag. Try again.")
  })

  it("does not call a paylink shortfall a failed tag claim", () => {
    expect(claimErrorMessage(new WalletError("registration.ticketCannotCover"))).toBe(
      "Couldn't finish signup with this payment. This payment doesn't cover the account deposit. Try again.",
    )
    for (const code of [
      "registration.ticketRefused",
      "registration.ticketBelowThreshold",
      "registration.fundingUncovered",
    ] as const)
      expect(claimErrorMessage(new WalletError(code))).toMatch(
        /^Couldn't finish signup with this payment\./,
      )
  })

  it("says what a golden ticket circuit refusal means, never the bare assert", () => {
    const unproven = (assert: string) =>
      new WalletError("registration.ticketUnproven", undefined, { data: { assert } })
    expect(claimErrorMessage(unproven("escrow class is not a paylink"))).toBe(
      "Couldn't finish signup with this payment. Its link was made with another version of the app.",
    )
    expect(claimErrorMessage(unproven("paylink amount below threshold"))).toMatch(
      /^Couldn't finish signup with this payment\. It's below the amount/,
    )
    // Not a sync delay: retrying proves the same leaf.
    const notUnderRoot = claimErrorMessage(unproven("paylink note is not under the root"))
    expect(notUnderRoot).toBe(
      "Couldn't finish signup with this payment. Its link can't be proven to waive the tag price.",
    )
    expect(notUnderRoot).not.toMatch(/try again/i)
    expect(claimErrorMessage(unproven("unnamed"))).toBe(
      "Couldn't claim your tag. Your payment couldn't be proven. Try again.",
    )
  })

  it("says what the service's class-pair refusals mean, never the raw code", () => {
    const unreviewed = claimErrorMessage(refusal(400, { error: "ticket_class_unreviewed" }))
    expect(unreviewed).toBe(
      "Couldn't finish signup with this payment. Its link was made with another version of the app.",
    )
    const unavailable = claimErrorMessage(refusal(503, { error: "ticket_classes_unavailable" }))
    expect(unavailable).toBe(
      "Couldn't finish signup with this payment right now. Try again in a moment.",
    )
  })
})
