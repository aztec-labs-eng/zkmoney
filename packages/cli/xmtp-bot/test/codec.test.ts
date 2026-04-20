import { describe, expect, test } from "vitest"
import {
  AztecFundTransferCodec,
  AztecFundTransferContentTypeId,
  buildAztecFundTransfer,
} from "@obsidion/sdk"

describe("AztecFundTransferCodec", () => {
  test("contentType identifier matches the canonical xyz.obsidion / aztec-fund-transfer / 1.0", () => {
    const codec = new AztecFundTransferCodec()
    expect(codec.contentType.authorityId).toBe("obsidion.xyz")
    expect(codec.contentType.typeId).toBe("aztec-fund-transfer")
    expect(codec.contentType.versionMajor).toBe(1)
    expect(codec.contentType.versionMinor).toBe(0)
    expect(AztecFundTransferContentTypeId).toBe(AztecFundTransferContentTypeId)
  })

  test("encode/decode round-trip preserves content", () => {
    const codec = new AztecFundTransferCodec()
    const content = buildAztecFundTransfer({
      senderTag: "sandbox-bot",
      noteHash: "0x" + "ab".repeat(32),
      token: { address: "0x" + "cd".repeat(32), symbol: "USDC", decimals: 6 },
      amountAtomic: "100000",
      networkId: "aztec-sandbox",
    })
    const encoded = codec.encode(content)
    expect(encoded.type).toEqual(codec.contentType)
    expect(encoded.fallback).toMatch(/USDC/)
    const decoded = codec.decode(encoded)
    expect(decoded).toEqual(content)
  })
})
