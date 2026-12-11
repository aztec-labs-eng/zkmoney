import { describe, expect, it } from "vitest"
import type { TicketSignupStash } from "@obsidion/front-core/headless"
import { ticketSplitFigures, ticketSplitSchedule } from "../../src/paylink/ticketSplit"

const STASH: TicketSignupStash = {
  fragment: "f",
  schedule: { fee: "5", minDeposit: "7" },
  amount: "100",
}
const SIGNED = { fee: 1n, min: 2n }

describe("ticketSplitSchedule", () => {
  it.each([
    ["nothing without a stashed link", null, SIGNED, undefined],
    ["the signed schedule", STASH, SIGNED, SIGNED],
    ["the one advertised before the ticket was spent", STASH, undefined, { fee: 5n, min: 7n }],
  ])("prices %s", (_, stash, signed, priced) => {
    expect(ticketSplitSchedule(stash, signed)).toEqual(priced)
  })
})

describe("ticketSplitFigures", () => {
  const read = {
    stash: STASH,
    schedule: SIGNED,
    sweepFee: 3n,
    proverTip: 4n,
    withdrawalFee: 6n,
    beforePasskey: false,
    waived: true,
  }
  const figures = {
    paylink: 100n,
    schedule: SIGNED,
    sweepFee: 3n,
    proverTip: 4n,
    withdrawalFee: 6n,
    ticket: true,
  }

  it.each([
    ["prices the note, the schedule, the tip and the fees", {}, figures],
    [
      "prices Standard's zero tip before the passkey, until the speed's quote answers",
      { proverTip: undefined, beforePasskey: true },
      { ...figures, proverTip: 0n },
    ],
    [
      "leaves the note out until its amount is read",
      { stash: { ...STASH, amount: undefined } },
      { ...figures, paylink: undefined },
    ],
    [
      "prices a link that pays the tag's price as no ticket",
      { stash: { ...STASH, paid: true as const }, waived: false },
      {
        ...figures,
        ticket: false,
      },
    ],
    [
      "prices a past user's link whose grant waives the tag as a ticket",
      { stash: { ...STASH, paid: true as const, pastUser: true as const }, waived: true },
      figures,
    ],
    ["prices nothing without a stashed link", { stash: null }, undefined],
    ["prices nothing without a schedule", { schedule: undefined }, undefined],
    ["prices nothing until the withdrawal fee is read", { withdrawalFee: undefined }, undefined],
    ["prices nothing after the passkey until the tip is read", { proverTip: undefined }, undefined],
  ])("%s", (_, over, priced) => {
    expect(ticketSplitFigures({ ...read, ...over })).toEqual(priced)
  })
})
