import { describe, expect, it } from "vitest"
import {
  type Evidence,
  candidatesFrom,
  evidenceOf,
  isComplete,
  preferredSlot,
  prfOutputFor,
} from "../src/policy/evidence.js"

const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill)
const first = bytes(32, 1)
const second = bytes(32, 2)

describe("evidence", () => {
  it("keeps only the flags and the two slots of a result", () => {
    const result = { backupEligible: true, prfFirst: first, credentialId: "x" }
    expect(evidenceOf(result as Evidence & { credentialId: string })).toEqual({
      backupEligible: true,
      prfFirst: first,
      prfSecond: undefined,
    })
  })

  it("is complete only with readable flags and the bound slot", () => {
    expect(isComplete({ backupEligible: true, prfFirst: first }, "first")).toBe(true)
    expect(isComplete({ backupEligible: false, prfFirst: first }, "first")).toBe(true)
    expect(isComplete({ backupEligible: true, prfFirst: first }, "second")).toBe(false)
    expect(isComplete({ prfFirst: first, prfSecond: second }, "first")).toBe(false)
  })
})

describe("prfOutputFor", () => {
  it("returns the bound slot behind the backup gate", () => {
    expect(
      prfOutputFor({ backupEligible: true, prfFirst: first, prfSecond: second }, "first"),
    ).toBe(first)
    expect(prfOutputFor({ backupEligible: true, prfSecond: second }, "second")).toBe(second)
  })

  it("refuses a device-bound or unreadable passkey before looking at the slots", () => {
    expect(() => prfOutputFor({ backupEligible: false, prfFirst: first }, "first")).toThrow(
      expect.objectContaining({ name: "DeviceBoundPasskeyError" }),
    )
    expect(() => prfOutputFor({ prfFirst: first }, "first")).toThrow(
      expect.objectContaining({ name: "DeviceBoundPasskeyError" }),
    )
  })

  it("tells a one-salt provider from no PRF at all", () => {
    expect(() => prfOutputFor({ backupEligible: true, prfFirst: first }, "second")).toThrow(
      expect.objectContaining({ name: "SingleSaltProviderError" }),
    )
    expect(() => prfOutputFor({ backupEligible: true, prfSecond: second }, "first")).toThrow(
      expect.objectContaining({ name: "SingleSaltProviderError" }),
    )
    expect(() => prfOutputFor({ backupEligible: true }, "first")).toThrow(
      expect.objectContaining({ name: "NoPrfError" }),
    )
  })
})

describe("candidatesFrom", () => {
  it("returns every slot the assertion answered", () => {
    expect(candidatesFrom({ backupEligible: true, prfFirst: first, prfSecond: second })).toEqual({
      first,
      second,
    })
    expect(candidatesFrom({ backupEligible: true, prfSecond: second })).toEqual({ second })
  })

  it("drops a malformed slot and keeps a valid sibling", () => {
    expect(
      candidatesFrom({ backupEligible: true, prfFirst: bytes(31), prfSecond: second }),
    ).toEqual({ second })
    expect(candidatesFrom({ backupEligible: true, prfFirst: first, prfSecond: bytes(33) })).toEqual(
      { first },
    )
    expect(() =>
      candidatesFrom({ backupEligible: true, prfFirst: bytes(31), prfSecond: bytes(0) }),
    ).toThrow(expect.objectContaining({ name: "NoPrfError" }))
  })

  it("applies the backup gate first and refuses an empty answer", () => {
    expect(() => candidatesFrom({ backupEligible: false, prfFirst: first })).toThrow(
      expect.objectContaining({ name: "DeviceBoundPasskeyError" }),
    )
    expect(() => candidatesFrom({ prfFirst: first })).toThrow(
      expect.objectContaining({ name: "DeviceBoundPasskeyError" }),
    )
    expect(() => candidatesFrom({ backupEligible: true })).toThrow(
      expect.objectContaining({ name: "NoPrfError" }),
    )
  })
})

describe("preferredSlot", () => {
  it("prefers the record's slot, then the attachment's, then first", () => {
    expect(preferredSlot("platform", "first")).toBe("first")
    expect(preferredSlot("platform")).toBe("second")
    expect(preferredSlot("cross-platform")).toBe("first")
    expect(preferredSlot(undefined)).toBe("first")
  })
})
