// @vitest-environment node
/** The one timestamp shape every activity row shows, and the short address. */
import { describe, expect, it } from "vitest"
import { rowTimestamp, shortAddr } from "../../src/ui/parts/format"

describe("rowTimestamp", () => {
  it("joins the date label and the time label", () => {
    const at = new Date(2026, 1, 3, 11, 15).getTime()
    const now = new Date(2026, 1, 10, 9, 0).getTime()
    expect(rowTimestamp(at, now)).toBe("03 February, 11:15") // debt-check-ignore: a figure, not copy
  })
})

describe("shortAddr", () => {
  it("keeps a value of ten characters or fewer whole, and cuts a longer one to 6 and 4", () => {
    expect(shortAddr("0x12345678")).toBe("0x12345678")
    expect(shortAddr("0x1234567890abcdef")).toBe("0x1234…cdef")
  })
})
