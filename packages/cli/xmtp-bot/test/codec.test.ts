import { describe, expect, test } from "vitest"
import {
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
  buildAztecSendTransfer,
} from "@obsidion/sdk"

describe("AztecSendTransferCodec", () => {
  test("contentType identifier matches the canonical xyz.obsidion / aztec-send-transfer / 1.1", () => {
    const codec = new AztecSendTransferCodec()
    expect(codec.contentType.authorityId).toBe("obsidion.xyz")
    expect(codec.contentType.typeId).toBe("aztec-send-transfer")
    expect(codec.contentType.versionMajor).toBe(1)
    expect(codec.contentType.versionMinor).toBe(1)
    expect(AztecSendTransferContentTypeId).toBe(AztecSendTransferContentTypeId)
  })

  test("encode/decode round-trip preserves content", () => {
    const codec = new AztecSendTransferCodec()
    const content = buildAztecSendTransfer({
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
