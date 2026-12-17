// @vitest-environment node
/** Whether a ticket signup's tag reads free: off the ticket, the signed waiver, or the marker. */
import { describe, expect, it } from "vitest"
import type { RegistrationTerms, TicketSignupStash } from "@obsidion/front-core/headless"
import { ticketTagWaived } from "../../../src/flows/paylink/ticketContinuation"

const schedule = { fee: "500", minDeposit: "150" }
const golden: TicketSignupStash = { fragment: "frag", schedule }
const paid: TicketSignupStash = { ...golden, paid: true }
const pastUser: TicketSignupStash = { ...paid, pastUser: true, feeWaived: true }
const signed = (feeWaived: boolean): RegistrationTerms => ({
  deadline: 1,
  fee: "500",
  minDeposit: "150",
  feeWaived,
})

describe("a ticket signup's tag waiver", () => {
  it.each([
    ["a ticket's, before and after its terms", golden, [undefined, signed(true)], true],
    ["a paid link's, which pays the name's price", paid, [undefined, signed(false)], false],
    ["a past user's before its terms, and on waived terms", pastUser, [null, signed(true)], true],
  ])("is %s", (_, marker, termsSeen, waived) => {
    for (const terms of termsSeen) expect(ticketTagWaived(marker, terms)).toBe(waived)
  })

  it("follows the signed terms over a past user's marker once they price the name", () => {
    expect(ticketTagWaived(pastUser, signed(false))).toBe(false)
    // Terms with no signed price yet leave the marker's expectation.
    expect(ticketTagWaived(pastUser, { deadline: 1 })).toBe(true)
  })
})
