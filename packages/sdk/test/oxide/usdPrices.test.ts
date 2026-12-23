import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { ETH_USD_FEED_DECIMALS, readEthUsd } from "../../src/oxide/usdPrices.js"
import { withMulticall } from "../utils/withMulticall.js"

const NOW = 1_800_000_000n
const USD_PER_ETH = 3_000n * 10n ** ETH_USD_FEED_DECIMALS

const fakeClient = ({ updatedAt = NOW } = {}) =>
  withMulticall({
    getBlock: vi.fn(async () => ({ timestamp: NOW })),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
      functionName === "decimals" ? 8 : [1n, USD_PER_ETH, 0n, updatedAt, 1n],
    ),
  }) as unknown as PublicClient

describe("readEthUsd", () => {
  it("answers the chain's feed, and refuses a stale one", async () => {
    expect(await readEthUsd(fakeClient(), 1n)).toBe(USD_PER_ETH)
    await expect(readEthUsd(fakeClient({ updatedAt: NOW - 2n * 60n * 60n }), 1n)).rejects.toThrow(
      /stale/,
    )
  })
})
