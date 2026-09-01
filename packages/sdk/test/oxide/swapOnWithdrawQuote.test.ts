import { describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { PublicClient } from "viem"
import {
  SWAP_ON_WITHDRAW_MAINNET_ADDRESSES,
  SwapOnWithdrawQuoteReader,
  swapOnWithdrawPath,
} from "../../src/oxide/swapOnWithdrawQuote.js"

const EXPECTED_PATHS = {
  USDC: "0x6b175474e89094c44da98b954eedeac495271d0f000064a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  USDT:
    "0x6b175474e89094c44da98b954eedeac495271d0f000064a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48000064dac17f958d2ee523a2206206994597c13d831ec7",
  ETH:
    "0x6b175474e89094c44da98b954eedeac495271d0f000064a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001f4c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
} as const

const quoterResult = (amountOut: bigint) => ({
  result: [amountOut, [], [], 123_456n],
})

function mockClient(result: unknown = quoterResult(1n)) {
  const simulateContract = vi.fn(async () => result)
  return {
    client: { simulateContract } as unknown as PublicClient,
    simulateContract,
  }
}

describe("SwapOnWithdrawQuoteReader", () => {
  it("pins Oxide's exact paths and fee tiers", () => {
    expect(swapOnWithdrawPath("USDC")).toBe(EXPECTED_PATHS.USDC)
    expect(swapOnWithdrawPath("USDT")).toBe(EXPECTED_PATHS.USDT)
    expect(swapOnWithdrawPath("ETH")).toBe(EXPECTED_PATHS.ETH)
  })

  it.each(["USDC", "USDT", "ETH"] as const)(
    "passes the exact atomic DAI input to QuoterV2 for %s",
    async (output) => {
      const amountIn = 123_456_789_012_345_678_901n
      const { client, simulateContract } = mockClient(quoterResult(42n))

      await new SwapOnWithdrawQuoteReader(client, Network.MAINNET).quoteExactInput(output, amountIn)

      expect(simulateContract).toHaveBeenCalledWith(
        expect.objectContaining({
          address: SWAP_ON_WITHDRAW_MAINNET_ADDRESSES.quoterV2,
          functionName: "quoteExactInput",
          args: [EXPECTED_PATHS[output], amountIn],
        }),
      )
    },
  )

  it.each([
    ["USDC", 6],
    ["USDT", 6],
    ["ETH", 18],
  ] as const)("returns exact atomic %s output with %i decimals", async (output, decimals) => {
    const amountOut = 9_876_543_210_123_456_789n
    const { client } = mockClient(quoterResult(amountOut))

    await expect(
      new SwapOnWithdrawQuoteReader(client, Network.MAINNET).quoteExactInput(output, 1n),
    ).resolves.toEqual({ amountOut, decimals })
  })

  it("rejects malformed QuoterV2 responses", async () => {
    const { client } = mockClient({ result: ["not-an-atomic-amount", [], [], 1n] })

    await expect(
      new SwapOnWithdrawQuoteReader(client, Network.MAINNET).quoteExactInput("USDC", 1n),
    ).rejects.toThrow("malformed quote")
  })

  it("propagates RPC failures", async () => {
    const rpcError = new Error("RPC unavailable")
    const simulateContract = vi.fn(async () => {
      throw rpcError
    })
    const client = { simulateContract } as unknown as PublicClient

    await expect(
      new SwapOnWithdrawQuoteReader(client, Network.MAINNET).quoteExactInput("ETH", 1n),
    ).rejects.toBe(rpcError)
  })

  it.each([Network.TESTNET, Network.SANDBOX])(
    "rejects %s before calling QuoterV2",
    async (network) => {
      const { client, simulateContract } = mockClient()

      await expect(
        new SwapOnWithdrawQuoteReader(client, network).quoteExactInput("USDC", 1n),
      ).rejects.toThrow("mainnet only")
      expect(simulateContract).not.toHaveBeenCalled()
    },
  )
})
