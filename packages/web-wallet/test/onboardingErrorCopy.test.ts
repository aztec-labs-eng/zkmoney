import { describe, expect, it } from "vitest"
import { AccountServiceError } from "@obsidion/front-core"
import { claimErrorMessage } from "../src/features/onboarding/onboardingErrorCopy"

const SERVER_MESSAGE = "a still-live NameClaim binds this device/name to another address"
const conflict = new AccountServiceError(409, SERVER_MESSAGE, {
  error: SERVER_MESSAGE,
  reason: "claim_conflict",
})

describe("claimErrorMessage", () => {
  it("says when a claim conflict clears instead of asking for an immediate retry", () => {
    const nowMs = Date.UTC(2026, 8, 1, 12, 0, 0)
    const until = Math.floor(nowMs / 1000) + 1800
    const time = new Date(until * 1000).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })

    const message = claimErrorMessage(conflict, until, nowMs)

    expect(message).toContain(`It clears at ${time}.`)
    expect(message).toMatch(/Try again after that\.$/)
    expect(message).not.toMatch(/\. Try again\.$/)
    expect(message).not.toContain(SERVER_MESSAGE)
  })

  it("falls back to the validity window when the deadline is unknown or already past", () => {
    const nowMs = Date.UTC(2026, 8, 1, 12, 0, 0)
    expect(claimErrorMessage(conflict, undefined, nowMs)).toContain("It clears within an hour.")
    expect(claimErrorMessage(conflict, Math.floor(nowMs / 1000) - 60, nowMs)).toContain(
      "It clears within an hour.",
    )
    expect(claimErrorMessage(conflict, Number.NaN, nowMs)).toContain("It clears within an hour.")
  })

  it("keeps the retry lead for every other failure", () => {
    expect(claimErrorMessage(new Error("boom"))).toBe("Couldn't claim your tag. boom. Try again.")
    const inflight = new AccountServiceError(409, "in flight", { reason: "claim_inflight" })
    expect(claimErrorMessage(inflight, 1)).toBe("Couldn't claim your tag. in flight. Try again.")
  })
})
