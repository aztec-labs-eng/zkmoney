// @vitest-environment node
/**
 * The rule both waiting rosters read: who is offered a resend, and what their row says. The pot
 * draft and the group screen render from this, so it is the one place the policy is stated.
 */
import { describe, expect, it } from "vitest"
import { inviteRowState } from "../../../src/features/paylink/inviteResend"

const outstanding = (over: Partial<Parameters<typeof inviteRowState>[0]> = {}) =>
  inviteRowState({ joined: false, joinLabel: "Invited", resend: "idle", ...over })

describe("inviteRowState", () => {
  it("offers a resend to an outstanding member whose invite reported success", () => {
    const row = outstanding({ delivery: { delivered: true } })
    expect(row.canResend).toBe(true)
    expect(row.resendDisabled).toBe(false)
    expect(row.label).toBe("Invited")
  })

  it("offers a resend to an outstanding member nothing is known about", () => {
    expect(outstanding().canResend).toBe(true)
  })

  it("keeps the louder treatment for a known failure, and still offers the resend", () => {
    const row = outstanding({ delivery: { delivered: false, reason: "failed" } })
    expect(row.label).toBe("Not delivered")
    expect(row.tone).toBe("pink")
    expect(row.canResend).toBe(true)
  })

  it("names the stale-binding case rather than blaming the send", () => {
    const row = outstanding({ delivery: { delivered: false, reason: "unreachable" } })
    expect(row.label).toBe("No messaging address")
    expect(row.tone).toBe("pink")
    expect(row.canResend).toBe(true)
  })

  it("says a queued invite goes out once messaging starts, without the failure tone", () => {
    const row = outstanding({ delivery: { delivered: false, reason: "queued" } })
    expect(row.label).toBe("Sends when messaging starts")
    expect(row.tone).toBeUndefined()
  })

  it("never offers a resend to a member who has joined", () => {
    const row = inviteRowState({ joined: true, joinLabel: "Joined ✓", resend: "idle" })
    expect(row.canResend).toBe(false)
    expect(row.label).toBe("Joined ✓")
  })

  it("does not offer a joined member the action even after a failed send", () => {
    const row = inviteRowState({
      joined: true,
      joinLabel: "Joined ✓",
      delivery: { delivered: false, reason: "failed" },
      resend: "idle",
    })
    expect(row.canResend).toBe(false)
    expect(row.label).toBe("Joined ✓")
  })

  it("holds the action shut while one is in flight and just after", () => {
    expect(outstanding({ resend: "sending" })).toMatchObject({
      resendLabel: "Sending",
      resendDisabled: true,
    })
    expect(outstanding({ resend: "sent" })).toMatchObject({
      resendLabel: "Sent",
      resendDisabled: true,
    })
  })
})
