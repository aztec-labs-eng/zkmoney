import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createObsidionFPCQuoteHandler } from "../../src/routes/obsidionFPC.js"
import type { ObsidionFPCService } from "../../src/ObsidionFPC/ObsidionFPCService.js"

describe("ObsidionFPC quote route", () => {
  const userAddress = AztecAddress.fromBigInt(1n)
  const acceptedAsset = AztecAddress.fromBigInt(2n)

  async function callQuoteHandler(
    service: Pick<ObsidionFPCService, "getQuote">,
    query: Record<string, string>,
  ) {
    const handler = createObsidionFPCQuoteHandler(service as ObsidionFPCService)
    const req = { query }
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    }

    await handler(req as any, res as any)
    return res
  }

  it("returns a signed quote from the canonical endpoint", async () => {
    const getQuote = vi.fn(async () => ({
      acceptedAsset: acceptedAsset.toString(),
      fjAmount: "1000000000000000",
      aaPaymentAmount: "1000",
      validUntil: 1773100800,
      signature: "a".repeat(128),
    }))
    const response = await callQuoteHandler(
      { getQuote },
      {
        user: userAddress.toString(),
        accepted_asset: acceptedAsset.toString(),
        fj_amount: "1000000000000000",
      },
    )

    expect(response.status).not.toHaveBeenCalled()
    expect(response.json).toHaveBeenCalledWith({
      acceptedAsset: acceptedAsset.toString(),
      fjAmount: "1000000000000000",
      aaPaymentAmount: "1000",
      validUntil: 1773100800,
      signature: "a".repeat(128),
    })
    expect(getQuote).toHaveBeenCalledWith(userAddress, acceptedAsset, 1000000000000000n)
  })

  it("rejects requests missing quote parameters", async () => {
    const getQuote = vi.fn()
    const response = await callQuoteHandler(
      { getQuote },
      { user: userAddress.toString(), fj_amount: "1000000000000000" },
    )

    expect(response.status).toHaveBeenCalledWith(400)
    expect(response.json).toHaveBeenCalledWith({
      error: "Missing required query parameters: user, accepted_asset, fj_amount",
    })
    expect(getQuote).not.toHaveBeenCalled()
  })
})
