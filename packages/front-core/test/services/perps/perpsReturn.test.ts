// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import { hyperliquidApi } from "../../../src/core/services/perps/hyperliquidApi"
import {
  PerpsReturnTooSmallError,
  quotePerpsReturn,
  sendPerpsReturn,
} from "../../../src/core/services/perps/perpsReturn"
import {
  perpsAccessGranted,
  PERPS_ACCESS_VERSION,
} from "../../../src/core/services/perps/perpsAccess"

const fees = [
  {
    finalityThreshold: 1000,
    minimumFee: 1,
    forwardFee: { low: 900_000n, med: 1_100_000n, high: 1_400_000n },
  },
  {
    finalityThreshold: 2000,
    minimumFee: 0,
    forwardFee: { low: 900_000n, med: 1_000_000n, high: 1_300_000n },
  },
]

afterEach(() => vi.restoreAllMocks())

describe("quotePerpsReturn", () => {
  it("takes the highest forwarding fee to Ethereum off what arrives", () => {
    expect(quotePerpsReturn(50_000_000n, fees)).toEqual({
      amount: 50_000_000n,
      forwardingFee: 1_400_000n,
      arrivesBeforeHyperliquidFee: 48_600_000n,
    })
  })

  it("refuses a return the forwarding fee would eat, and a route Circle does not forward", () => {
    expect(() => quotePerpsReturn(1_400_000n, fees)).toThrow(PerpsReturnTooSmallError)
    expect(() =>
      quotePerpsReturn(5_000_000n, [{ finalityThreshold: 1000, minimumFee: 1 }]),
    ).toThrow("no forwarding")
  })
})

describe("sendPerpsReturn", () => {
  it("signs a CCTP withdrawal to the deposit address on Ethereum and sends it", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ status: "ok" }), { status: 200 }))
    const depositAddress = `0x${"5a".repeat(20)}` as const

    await sendPerpsReturn(
      {
        api: hyperliquidApi("Mainnet", "https://hl.test"),
        key: privateKeyToAccount(`0x${"22".repeat(32)}`),
      },
      { amount: 10_000_000n, from: "perp", depositAddress, nonce: 5 },
    )

    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body))
    expect(body.action).toMatchObject({
      type: "sendToEvmWithData",
      hyperliquidChain: "Mainnet",
      destinationRecipient: depositAddress,
      destinationChainId: 0,
      amount: "10",
      data: "0x",
    })
  })
})

describe("perpsAccessGranted", () => {
  it("opens the route only for a declaration of the current version", () => {
    expect(perpsAccessGranted({ version: PERPS_ACCESS_VERSION, acceptedAt: 1 })).toBe(true)
    expect(perpsAccessGranted({ version: PERPS_ACCESS_VERSION - 1, acceptedAt: 1 })).toBe(false)
    expect(perpsAccessGranted(null)).toBe(false)
  })
})
