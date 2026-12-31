import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { BN254_FR_MODULUS } from "@obsidion/core/constants"
import { splitLinkKey, splitShareRequestId } from "../../src/core/split/splitKeys"

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const MAINNET_V6 = "0xE37A2663Cc9c119BA41572C40fAb0bbb23a5402f"
const SEPOLIA_V6 = "0x1f435a7F2dA358caF887A470FAeEE7d5D5f4eFBA"
const LATER = "0x" + "11".repeat(20)

describe("splitLinkKey", () => {
  // A changed derivation strands every split already published: no device finds it again.
  it.each([
    ["mainnet v6", MAINNET_V6, "2a30e9f7355d52b68f56ae7e5f6afc61"],
    ["mainnet v6, lowercase", MAINNET_V6.toLowerCase(), "2a30e9f7355d52b68f56ae7e5f6afc61"],
    ["Sepolia v6", SEPOLIA_V6, "2a30e9f7355d52b68f56ae7e5f6afc61"],
    ["a later rollup", LATER, "629e070c6aa5c208be930f2881aa06be"],
  ])("derives the seed every split published on %s is under", (_label, rollup, seed) => {
    expect(hex(splitLinkKey(new Fr(0x1234n), rollup, 0).seed)).toBe(seed)
  })

  it("gives each split and each master secret its own key", () => {
    const seeds = [
      splitLinkKey(new Fr(0x1234n), LATER, 0),
      splitLinkKey(new Fr(0x1234n), LATER, 1),
      splitLinkKey(new Fr(0x1235n), LATER, 0),
    ].map((key) => hex(key.seed))
    expect(new Set(seeds).size).toBe(3)
  })
})

describe("splitShareRequestId", () => {
  const { seed } = splitLinkKey(new Fr(0x1234n), MAINNET_V6, 0)

  // The payer's page and the requester's devices each derive it, so a change splits them apart.
  it("derives the id a payer's send carries for each share", () => {
    expect(splitShareRequestId(seed, 1)).toBe(
      "0x2f103a3bc419cf7053047877b3c98b0556f30d6028e75643ef9b5e78e33c6538",
    )
    expect(splitShareRequestId(seed, 1)).not.toBe(splitShareRequestId(seed, 0))
  })

  it("is a field, as a send's Transfer.meta carries it", () => {
    const id = splitShareRequestId(seed, 0)
    expect(id).toMatch(/^0x[0-9a-f]{64}$/)
    expect(BigInt(id) < BN254_FR_MODULUS).toBe(true)
    expect(new Fr(BigInt(id)).toString()).toBe(id)
  })
})
