/** The creator's draft check and its flow's state. */
import { describe, expect, it } from "vitest"
import { selectDonationDraft } from "../../../src/flows/donate/donationDraft"
import {
  newDonationTransition,
  type NewDonationState,
} from "../../../src/flows/donate/donationLinkCreation"

const ADDRESS = "0x12f61ab980c463c3ecf53fad0611ea385d15b866"

describe("selectDonationDraft", () => {
  it("makes a link from a checksummed address, a title and optional https terms", () => {
    expect(selectDonationDraft({ address: ` ${ADDRESS} `, title: "Fund", terms: "" }).link).toEqual(
      {
        recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
        title: "Fund",
      },
    )
  })

  it("names each field a link can't carry", () => {
    const zero = `0x${"0".repeat(40)}`
    expect(selectDonationDraft({ address: zero, title: "", terms: "http://x.org" })).toEqual({
      wrong: { address: true, title: true, terms: true },
    })
  })
})

describe("newDonationTransition", () => {
  const published: NewDonationState = {
    shown: true,
    published: { operationId: "a", url: "https://card/d/a" },
  }

  it("publishes one link at a time, unless the one held failed", () => {
    const next = { type: "published", operationId: "b", url: "https://card/d/b" } as const
    expect(newDonationTransition(published, { ...next, replaces: false })).toBe(published)
    expect(
      newDonationTransition(published, { ...next, replaces: true }).published?.operationId,
    ).toBe("b")
  })

  it("drops only the link whose publishing failed", () => {
    expect(newDonationTransition(published, { type: "failed", operationId: "b" })).toBe(published)
    expect(newDonationTransition(published, { type: "failed", operationId: "a" })).toEqual({
      shown: false,
    })
  })
})
