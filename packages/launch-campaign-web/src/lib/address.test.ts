import { describe, expect, it } from "vitest"
import { isAddressLike, truncateAddress } from "./address"

describe("truncateAddress", () => {
  it("splits the frame's example address into its styled runs", () => {
    // 0x4a888F23d7D...0E3da6A9f
    expect(truncateAddress("0x4a888F23d7D6b4a1c9E8f0B2d5A7c3E10E3da6A9f")).toEqual({
      prefix: "0x",
      leadHighlight: "4a888",
      lead: "F23d",
      tail: "0E3d",
      tailHighlight: "a6A9f",
    })
  })

  it("reassembles to the original characters around the ellipsis", () => {
    const parts = truncateAddress("0x4a888F23d7D6b4a1c9E8f0B2d5A7c3E10E3da6A9f")!
    expect(parts.prefix + parts.leadHighlight + parts.lead).toBe("0x4a888F23d")
    expect(parts.tail + parts.tailHighlight).toBe("0E3da6A9f")
  })

  it("returns null when there is nothing to truncate", () => {
    expect(truncateAddress("0x4a888F23")).toBeNull()
    expect(truncateAddress("honktheg00se")).toBeNull()
    expect(truncateAddress("")).toBeNull()
  })
})

describe("isAddressLike", () => {
  it("accepts a full-length hex address, ignoring surrounding space", () => {
    expect(isAddressLike("  0x4a888F23d7D6b4a1c9E8f0B2d5A7c3E10E3da6A9  ")).toBe(true)
  })

  it("rejects partial input, so lookup does not fire mid-typing", () => {
    expect(isAddressLike("0x4a888")).toBe(false)
    expect(isAddressLike("0x4a888F23d7D6b4a1c9E8f0B2d5A7c3E10E3da6A9ff")).toBe(false)
    expect(isAddressLike("not-an-address")).toBe(false)
  })
})
