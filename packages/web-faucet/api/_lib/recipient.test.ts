import { describe, expect, it } from "vitest"
import { classifyRecipient, RecipientError } from "./recipient.js"

describe("classifyRecipient", () => {
  it("accepts a checksummed address", () => {
    const result = classifyRecipient("0x6440f144b7e50D6a8439336510312d2F54beB01D")
    expect(result).toEqual({
      kind: "address",
      address: "0x6440f144b7e50D6a8439336510312d2F54beB01D",
    })
  })

  it("accepts a lowercase address and checksums it", () => {
    const result = classifyRecipient(" 0x6440f144b7e50d6a8439336510312d2f54beb01d ")
    expect(result).toEqual({
      kind: "address",
      address: "0x6440f144b7e50D6a8439336510312d2F54beB01D",
    })
  })

  it("rejects a mixed-case address with a bad checksum", () => {
    expect(() => classifyRecipient("0x6440F144b7e50D6a8439336510312d2F54beB01D")).toThrow(
      RecipientError,
    )
  })

  it("rejects malformed hex", () => {
    expect(() => classifyRecipient("0x1234")).toThrow(RecipientError)
    expect(() => classifyRecipient("0xnothex")).toThrow(RecipientError)
  })

  it("accepts and normalizes ENS names, including CCIP subdomains", () => {
    expect(classifyRecipient("Vitalik.ETH")).toEqual({ kind: "ens", name: "vitalik.eth" })
    expect(classifyRecipient("user.cb.id")).toEqual({ kind: "ens", name: "user.cb.id" })
  })

  it("rejects non-names", () => {
    expect(() => classifyRecipient("")).toThrow(RecipientError)
    expect(() => classifyRecipient("nodots")).toThrow(RecipientError)
    expect(() => classifyRecipient(".eth")).toThrow(RecipientError)
    expect(() => classifyRecipient("name.")).toThrow(RecipientError)
    expect(() => classifyRecipient(42)).toThrow(RecipientError)
    expect(() => classifyRecipient("a".repeat(300))).toThrow(RecipientError)
  })
})
