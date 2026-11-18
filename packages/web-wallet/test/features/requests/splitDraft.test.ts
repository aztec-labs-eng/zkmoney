import { describe, expect, it } from "vitest"
import {
  draftSplit,
  payerOf,
  type DraftPerson,
} from "../../../src/features/requests/splits/splitDraft"

const PRIYA = "priya"
const ALEX = "Alex Smith"
const priya: DraftPerson = { payer: { tag: PRIYA }, amount: "" }
const alex: DraftPerson = { payer: { name: ALEX }, amount: "" }

describe("draftSplit", () => {
  it("splits equally in whole cents and leaves the requester what is left over", () => {
    expect(draftSplit(100, [priya, alex], "equal")).toEqual({ mine: 3334, shares: [3333, 3333] })
  })

  it("asks for a total and someone to split it with", () => {
    expect(draftSplit(null, [priya], "equal").error).toBe("noAmount")
    expect(draftSplit(60, [], "equal").error).toBe("noPeople")
    expect(draftSplit(0.01, [priya], "equal").error).toBe("tooSmall")
  })

  it("asks each person what they were given and leaves the rest to the requester", () => {
    const custom = [
      { ...priya, amount: "12.50" },
      { ...alex, amount: "$7" },
    ]
    expect(draftSplit(30, custom, "custom")).toEqual({ mine: 1050, shares: [1250, 700] })
    expect(draftSplit(15, custom, "custom").error).toBe("tooMuch")
    expect(draftSplit(30, [{ ...priya, amount: "" }], "custom").error).toBe("badAmount")
  })
})

describe("payerOf", () => {
  const ctx = {
    ownTag: "joe",
    people: [] as DraftPerson[],
    contacts: [{ tag: PRIYA, name: "Priya" }],
  }

  it("adds a tag for @tag or a contact, and a name otherwise", () => {
    expect(payerOf(`@${PRIYA}.zk.money`, ctx)).toEqual({ tag: PRIYA })
    expect(payerOf("Priya", ctx)).toEqual({ tag: PRIYA })
    expect(payerOf(` ${ALEX} `, ctx)).toEqual({ name: ALEX })
  })

  it("refuses the requester, someone already listed, and a name too long", () => {
    expect(payerOf("@joe", ctx)).toBe("self")
    expect(payerOf(PRIYA, { ...ctx, people: [priya] })).toBe("already")
    expect(payerOf(ALEX.toLowerCase(), { ...ctx, people: [alex] })).toBe("already")
    expect(payerOf("n".repeat(33), ctx)).toBe("long")
    expect(payerOf("  ", ctx)).toBe("empty")
  })
})
