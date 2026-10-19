import { describe, expect, it } from "vitest"
import { namehash } from "viem"
import { addrCalldata, dnsEncode, explainResolverError, parseDestination } from "../src/lib/resolve"

describe("parseDestination", () => {
  it("takes a checksummed address as is", () => {
    const d = parseDestination("0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48")
    expect(d).toEqual({ kind: "address", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" })
  })

  it("rejects a malformed address rather than treating it as a tag", () => {
    expect(parseDestination("0x1234")).toBeNull()
  })

  it("normalizes a tag: lowercase, no @, no trailing domain", () => {
    for (const input of ["alice", "@Alice", "alice.zk.money", " ALICE.ZK.MONEY "]) {
      expect(parseDestination(input)).toEqual({ kind: "tag", tag: "alice", name: "alice.zk.money" })
    }
  })

  it("composes under the configured domain", () => {
    expect(parseDestination("bob", "oxidestaging.eth")).toEqual({
      kind: "tag",
      tag: "bob",
      name: "bob.oxidestaging.eth",
    })
  })

  it("rejects tags with spaces, dots or symbols", () => {
    expect(parseDestination("al ice")).toBeNull()
    expect(parseDestination("alice.bob")).toBeNull()
    expect(parseDestination("-alice")).toBeNull()
    expect(parseDestination("")).toBeNull()
  })
})

describe("dnsEncode", () => {
  it("writes length-prefixed labels with a zero terminator", () => {
    // "alice" (5) + "zk" (2) + "money" (5) + 0
    expect(dnsEncode("alice.zk.money")).toBe("0x05616c696365027a6b056d6f6e657900")
  })
})

describe("addrCalldata", () => {
  it("is addr(bytes32) over the namehash", () => {
    const data = addrCalldata("alice.zk.money")
    expect(data.slice(0, 10)).toBe("0x3b3b57de") // addr(bytes32) selector
    expect(data.slice(10)).toBe(namehash("alice.zk.money").slice(2))
  })
})

describe("explainResolverError", () => {
  it("names an unregistered tag by the Resolver__UserNotFound selector", () => {
    const e = Object.assign(new Error("reverted"), { cause: { signature: "0x9a66e130" } })
    expect(explainResolverError(e, "harry.zk.money").message).toBe("No zk.money account has this tag.")
  })
  it("falls back to the short message", () => {
    const e = Object.assign(new Error("boom"), { shortMessage: "HTTP request failed" })
    expect(explainResolverError(e, "x.zk.money").message).toMatch(/Could not resolve x.zk.money: HTTP/)
  })
})
