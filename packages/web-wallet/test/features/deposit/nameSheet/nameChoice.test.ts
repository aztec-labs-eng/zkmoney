// @vitest-environment node
// The name sheet's read of what was typed, and when a pick confirms the tag.
import { describe, expect, it } from "vitest"
import {
  confirmsAtPick,
  nameChoice,
  nameClaimable,
} from "../../../../src/features/deposit/ChooseNameSheet/nameChoice"

describe("the name typed in place of the drawn tag", () => {
  it("folds to its usable form, and is another name only when it differs", () => {
    expect(nameChoice("Alice", "bob")).toEqual({ name: "alice", fresh: true })
    expect(nameChoice("bob", "bob").fresh).toBe(false)
    expect(nameChoice("-", "bob")).toEqual({ name: null, fresh: false })
  })

  it("is claimable once the check settles it as free", () => {
    expect(nameClaimable(true, { status: "available", checking: false })).toBe(true)
    expect(nameClaimable(true, { status: "available", checking: true })).toBe(false)
    expect(nameClaimable(true, { status: "reserved", checking: false })).toBe(false)
    expect(nameClaimable(false, { status: "available", checking: false })).toBe(false)
  })
})

describe("a pick", () => {
  it("confirms the tag only for a paid name on the deposit screen", () => {
    expect(confirmsAtPick("pay", "/deposit")).toBe(true)
    expect(confirmsAtPick("pay", "/settings")).toBe(false)
    expect(confirmsAtPick("past-user", "/deposit")).toBe(false)
    expect(confirmsAtPick("invite", "/deposit")).toBe(false)
  })
})
