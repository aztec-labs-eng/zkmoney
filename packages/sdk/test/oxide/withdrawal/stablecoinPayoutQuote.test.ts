import { describe, expect, it } from "vitest"
import {
  encodeAbiParameters,
  encodeEventTopics,
  erc20Abi,
  getAddress,
  type Address,
  type Hex,
} from "viem"
import { MAINNET_DAI, MAINNET_USDC, MAINNET_USDT } from "@obsidion/l1-contracts/deposit_tokens.js"
import { quoteStablecoinPayout } from "../../../src/oxide/withdrawal/stablecoinPayoutQuote.js"

const EXECUTOR = getAddress(`0x${"5c".repeat(20)}`)
const PORTAL = getAddress(`0x${"70".repeat(20)}`)
const RECIPIENT = getAddress(`0x${"66".repeat(20)}`)
const ELSEWHERE = getAddress(`0x${"99".repeat(20)}`)
const DAI = MAINNET_DAI.toString() as Address
const USDC = MAINNET_USDC.toString() as Address
const USDT = MAINNET_USDT.toString() as Address

interface Log {
  address: Address
  topics: Hex[]
  data: Hex
}

const transfer = (token: Address, to: Address, value: bigint): Log => ({
  address: token,
  topics: encodeEventTopics({
    abi: erc20Abi,
    eventName: "Transfer",
    args: { from: EXECUTOR, to },
  }) as Hex[],
  data: encodeAbiParameters([{ type: "uint256" }], [value]),
})

/** An L1 whose executor serves `PORTAL`, and whose simulated `execute` runs emit `runs`' logs in turn. */
function l1(...runs: Log[][]) {
  return {
    readContract: async ({ functionName }: { functionName: string }) =>
      // The balance probe reads back the marker of slot 0.
      functionName === "PORTAL" ? PORTAL : 1n << 128n,
    simulateBlocks: async () => {
      const logs = runs.shift()
      return logs ? [{ calls: [{ status: "success", logs }] }] : []
    },
  } as never
}

const args = {
  executor: EXECUTOR,
  token: DAI,
  amount: 100n * 10n ** 18n,
  proverTip: 0n,
  relayerTip: 10n ** 17n,
  recipient: RECIPIENT,
}

describe("quoteStablecoinPayout", () => {
  it.each([
    ["DAI", 99n * 10n ** 18n],
    ["USDC", 98_000_000n],
    ["USDT", 97_000_000n],
  ] as const)("prices what the recipient gets in %s", async (output, expected) => {
    const run = [
      transfer(DAI, RECIPIENT, 99n * 10n ** 18n),
      transfer(USDC, RECIPIENT, 98_000_000n),
      transfer(USDT, RECIPIENT, 97_000_000n),
      transfer(USDC, ELSEWHERE, 1n),
    ]
    expect(await quoteStablecoinPayout(l1(run), { ...args, output })).toEqual({
      amountOut: expected,
      gasOut: 0n,
    })
  })

  it("prices a gas share the pool skips now as paid", async () => {
    const skipped = [transfer(USDC, RECIPIENT, 98_000_000n)]
    const withoutShare = [transfer(USDC, RECIPIENT, 93_000_000n)]
    const quote = await quoteStablecoinPayout(l1(skipped, withoutShare), {
      ...args,
      output: "USDC",
      daiForGas: 5n * 10n ** 18n,
    })
    expect(quote).toEqual({ amountOut: 93_000_000n, gasOut: 0n })
  })
})
