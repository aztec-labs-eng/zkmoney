/**
 * The quote prices what the executor pays the recipient off a simulated release. Here the release
 * is a fake executor that swaps DAI to USDC one to one and skips the gas share, as it does when the
 * DAI/WETH pool is off the price feed.
 */
import { describe, expect, it } from "vitest"
import { decodeStablecoinWithdrawalPayload } from "@oxide/oxide-lib/stablecoin_withdrawal_executor.js"
import { StablecoinWithdrawalExecutorAbi } from "@oxide/l1-contracts/artifacts.js"
import {
  decodeFunctionData,
  hexToBigInt,
  hexToBytes,
  numberToHex,
  type Address,
  type Hex,
} from "viem"
import { quoteStablecoinPayout } from "../../../src/oxide/withdrawal/stablecoinPayoutQuote.js"

const DAI_BALANCE_SLOT = 2n
const BALANCE_SLOT_MARKER = 1n << 128n
const ADDRESS = (byte: string) => `0x${byte.repeat(20)}` as Address
const word = (value: bigint) => numberToHex(value, { size: 32 })

/** An executor that pays the route on what it holds less the relayer tip, and buys no ETH. */
function skippingGasClient() {
  return {
    readContract: async () => BALANCE_SLOT_MARKER + DAI_BALANCE_SLOT,
    simulateBlocks: async ({ blocks: [block] }: { blocks: [never] }) => {
      const { stateOverrides, calls } = block as unknown as {
        stateOverrides: [{ stateDiff: [{ value: Hex }] }]
        calls: { data: Hex }[]
      }
      const held = hexToBigInt(stateOverrides[0].stateDiff[0].value)
      const { args } = decodeFunctionData({
        abi: StablecoinWithdrawalExecutorAbi,
        data: calls[2]!.data,
      })
      const payload = decodeStablecoinWithdrawalPayload(
        Buffer.from(hexToBytes((args as readonly unknown[])[2] as Hex)),
      )
      const usdc = (held - payload.relayerTip) / 10n ** 12n
      return [
        {
          calls: [
            { status: "success", data: word(0n) },
            { status: "success", data: word(0n) },
            { status: "success", data: "0x" },
            { status: "success", data: word(usdc) },
            { status: "success", data: word(0n) },
          ],
        },
      ]
    },
  }
}

describe("quoteStablecoinPayout", () => {
  it("prices a gas share the pool skips now as if it pays, so minOut holds once it does", async () => {
    const daiForGas = 5n * 10n ** 18n
    const quote = await quoteStablecoinPayout(skippingGasClient() as never, {
      executor: ADDRESS("5c"),
      portal: ADDRESS("70"),
      token: ADDRESS("da"),
      output: "USDC",
      daiForGas,
      amount: 100n * 10n ** 18n,
      proverTip: 0n,
      relayerTip: 0n,
      recipient: ADDRESS("dd"),
    })
    expect(quote).toEqual({ amountOut: 95_000_000n, gasOut: 0n })
  })
})
