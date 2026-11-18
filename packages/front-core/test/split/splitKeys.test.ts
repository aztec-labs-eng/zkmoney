import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BN254_FR_MODULUS } from "@obsidion/core/constants"
import { splitLinkKey, splitShareRequestId } from "../../src/core/split/splitKeys"

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

describe("splitLinkKey", () => {
  // A changed derivation strands every split already published: no device finds it again.
  it("derives the seed every published split is under", () => {
    expect(hex(splitLinkKey(new Fr(0x1234n), 0).seed)).toBe("2a30e9f7355d52b68f56ae7e5f6afc61")
  })

  it("gives each split and each master secret its own key", () => {
    const seeds = [
      splitLinkKey(new Fr(0x1234n), 0),
      splitLinkKey(new Fr(0x1234n), 1),
      splitLinkKey(new Fr(0x1235n), 0),
    ].map((key) => hex(key.seed))
    expect(new Set(seeds).size).toBe(3)
  })
})

describe("splitShareRequestId", () => {
  const key = splitLinkKey(new Fr(0x1234n), 0)

  it("names the same request on every device", () => {
    expect(splitShareRequestId(key, 1)).toBe(
      splitShareRequestId(splitLinkKey(new Fr(0x1234n), 0), 1),
    )
    expect(splitShareRequestId(key, 1)).not.toBe(splitShareRequestId(key, 0))
  })

  it("is a field, as a send's Transfer.meta carries it", () => {
    const id = splitShareRequestId(key, 0)
    expect(id).toMatch(/^0x[0-9a-f]{64}$/)
    expect(BigInt(id) < BN254_FR_MODULUS).toBe(true)
    expect(new Fr(BigInt(id)).toString()).toBe(id)
  })
})
