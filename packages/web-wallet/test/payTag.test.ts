import { describe, expect, it } from "vitest"
import { parseScannedTag, payMeUrl } from "../src/lib/payTag"

describe("payMeUrl", () => {
  it("encodes the canonical pay destination", () => {
    expect(payMeUrl("honktheg00se")).toBe("https://zk.money/payme/honktheg00se")
  })

  it("round-trips through the scanner parser", () => {
    expect(parseScannedTag(payMeUrl("honktheg00se"))).toBe("honktheg00se")
  })
})

describe("parseScannedTag", () => {
  it("accepts /payme/<tag> on any origin", () => {
    expect(parseScannedTag("https://zk.money/payme/alice")).toBe("alice")
    expect(parseScannedTag("http://localhost:5499/payme/alice")).toBe("alice")
    expect(parseScannedTag("zk.money/payme/alice")).toBe("alice")
    expect(parseScannedTag("https://zk.money/payme/alice/")).toBe("alice")
  })

  it("accepts the bare <tag>.zk.money host form", () => {
    expect(parseScannedTag("honktheg00se.zk.money")).toBe("honktheg00se")
    expect(parseScannedTag("https://honktheg00se.zk.money")).toBe("honktheg00se")
  })

  it("accepts a plain @tag and lowercases", () => {
    expect(parseScannedTag("@Alice")).toBe("alice")
    expect(parseScannedTag("  https://zk.money/payme/ALICE  ")).toBe("alice")
  })

  it("rejects anything that is not a zk.money tag", () => {
    expect(parseScannedTag("")).toBeNull()
    expect(parseScannedTag("hello world")).toBeNull()
    expect(parseScannedTag("https://example.com/payme")).toBeNull()
    expect(parseScannedTag("https://zk.money/link#abc")).toBeNull()
    expect(parseScannedTag("https://zk.money/payme/../etc")).toBeNull()
    expect(parseScannedTag("https://evil.zk.money.example.com/")).toBeNull()
    expect(parseScannedTag("bitcoin:1abc")).toBeNull()
    expect(parseScannedTag("@not a tag")).toBeNull()
  })
})
