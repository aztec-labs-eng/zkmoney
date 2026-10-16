import { describe, expect, it } from "vitest"
import { ensNameOf } from "../src/lib/ens"

describe("ensNameOf", () => {
  it("normalizes a typed name", () => {
    expect(ensNameOf("Vitalik.ETH")).toBe("vitalik.eth")
    expect(ensNameOf("alice.fkey.id")).toBe("alice.fkey.id")
  })
  it("is not a name for an address, a bare word, or text ENS rejects", () => {
    expect(ensNameOf("0xd8da6bf26964af9d7eed9e03e53415d37aa96045")).toBeUndefined()
    expect(ensNameOf("rainbow")).toBeUndefined()
    expect(ensNameOf("a..eth")).toBeUndefined()
  })
})
