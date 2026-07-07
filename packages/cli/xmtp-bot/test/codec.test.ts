import { describe, expect, test } from "vitest"
import {
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
  buildAztecSendTransfer,
} from "@obsidion/sdk"

describe("AztecSendTransferCodec", () => {
  test("contentType identifier matches the canonical obsidion.xyz / aztec-send-transfer / 2.0", () => {
    const codec = new AztecSendTransferCodec()
    expect(codec.contentType.authorityId).toBe("obsidion.xyz")
    expect(codec.contentType.typeId).toBe("aztec-send-transfer")
    expect(codec.contentType.versionMajor).toBe(2)
    expect(codec.contentType.versionMinor).toBe(0)
    expect(AztecSendTransferContentTypeId).toBe(AztecSendTransferContentTypeId)
  })

  test("encode/decode round-trip preserves content (2.0 shape with required txHash)", () => {
    const codec = new AztecSendTransferCodec()
    const content = buildAztecSendTransfer({
      senderTag: "sandbox-bot",
      token: { address: "0x" + "cd".repeat(32), symbol: "USDC", decimals: 6 },
      amountAtomic: "100000",
      networkId: "aztec-sandbox",
      txHash: "0x" + "ab".repeat(32),
    })
    const encoded = codec.encode(content)
    expect(encoded.type).toEqual(codec.contentType)
    expect(encoded.fallback).toMatch(/USDC/)
    const decoded = codec.decode(encoded)
    expect(decoded).toEqual(content)
    expect(decoded.txHash).toBe("0x" + "ab".repeat(32))
  })
})
