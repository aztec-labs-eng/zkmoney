import { describe, expect, it } from "vitest"
import type { TicketSignupStash } from "@obsidion/front-core/headless"
import { linkDeposit } from "../../../src/flows/paylink/ticketContinuation"
import type { LinkDeposit } from "../../../src/flows/onboarding/tagClaim"
import { PAYLINK_FRAGMENT } from "../../fixtures/scanPayloads"

const marker = (over: Partial<TicketSignupStash> = {}): TicketSignupStash => ({
  fragment: PAYLINK_FRAGMENT,
  schedule: { fee: "1", minDeposit: "5" },
  paid: true,
  amount: "100",
  ...over,
})

describe("linkDeposit", () => {
  it.each([
    ["no marker", null],
    ["a ticket's marker, which pays no deposit", marker({ paid: undefined })],
    ["a paid marker whose note is unread", marker({ amount: undefined })],
  ])("pays nothing for %s", (_, stash) => {
    expect(linkDeposit(stash)).toBeUndefined()
  })

  it("pays the note with no tip when the split committed none", () => {
    expect(linkDeposit(marker())).toStrictEqual({
      fragment: PAYLINK_FRAGMENT,
      amount: 100n,
      proverTip: 0n,
    })
  })

  it("carries the tip, speed, fee and sender the split committed, for the claim to take", () => {
    const deposit: LinkDeposit | undefined = linkDeposit(
      marker({ proverTip: "7", speed: "faster", withdrawalFee: "0", senderTag: "alice" }),
    )
    expect(deposit).toStrictEqual({
      fragment: PAYLINK_FRAGMENT,
      amount: 100n,
      proverTip: 7n,
      speed: "faster",
      withdrawalFee: "0",
      senderTag: "alice",
    })
  })

  it("drops an empty sender tag", () => {
    expect(linkDeposit(marker({ senderTag: "" }))).not.toHaveProperty("senderTag")
  })
})
