// An ETH, USDC, USDT or gas-share payout runs on the deployment's MultiStepExecutor where it has the route's adapters.
import { describe, expect, it } from "vitest"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress } from "viem"
import { planPayoutLeg, splitLeg } from "../../../src/flows/withdraw/withdrawGateway"

const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const ADAPTERS = { makerPsm: at(0xa1), uniswapV3: at(0xa4), weth: at(0xa5) }
const EXECUTOR = { id: "fea-multistep-v6", address: at(0xe0), adapters: ADAPTERS }
const TUPLE = {
  bridgeKey: "dai",
  portal: at(0xb0),
  l2Token: at(0xc2),
  token: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  feeJar: at(0x6a),
  plainWithdrawalExecutor: at(0xd0),
} as OxideEnvTuple
const RECIPIENT = at(0xb1)
const RECOVERER = { account: at(0x5a), secret: "0x09" as never }
const COMMIT = { relayerTip: 2n * 10n ** 18n, amountOut: 3n * 10n ** 16n, decimals: 18 }

const GAS = 5n * 10n ** 18n

const plan = (
  executor: unknown,
  output: "DAI" | "USDC" | "USDT" | "ETH" = "ETH",
  over: { commit?: object; daiForGas?: bigint } = {},
) =>
  planPayoutLeg(
    {
      oxideTuple: { read: async () => TUPLE },
      withdrawalExecutorAt: () => {
        throw new Error("the executor route reads no plain executor")
      },
      multiStepExecutor: async () => executor,
    } as never,
    async () => RECOVERER,
    output,
    RECIPIENT,
    100n * 10n ** 18n,
    { ...COMMIT, ...over.commit },
    TUPLE,
    0n,
    over.daiForGas,
  )

describe("planPayoutLeg for ETH", () => {
  it("runs the swap on the executor, under the quote's floor, and records the executor", async () => {
    const { options, record } = splitLeg(await plan(EXECUTOR))
    expect(options?.multiStep?.executor).toBe(EXECUTOR)
    expect(record).toMatchObject({
      deployment: { executor: EXECUTOR.address },
      relayerTip: "0",
      withdrawalFee: WITHDRAWAL_FEES.dai.toString(),
      swapRelayerTip: COMMIT.relayerTip.toString(),
      swapEstimatedOut: COMMIT.amountOut.toString(),
      executorSwap: {
        executor: EXECUTOR.address,
        minOut: "29400000000000000", // 2% under the quote
        wethAdapter: ADAPTERS.weth,
      },
    })
  })
})

describe("planPayoutLeg for a swapped payout", () => {
  const PAYOUT = { ...EXECUTOR, adapters: { ...ADAPTERS, curve: at(0xa2) } }
  const commit = { amountOut: 90_000_000n, decimals: 6, gasOut: 10n ** 16n }

  it.each(["USDC", "USDT"] as const)(
    "puts %s's floor and the gas share's under the quote",
    async (output) => {
      const { options, record } = splitLeg(await plan(PAYOUT, output, { commit, daiForGas: GAS }))
      expect(options?.multiStep).toMatchObject({ executor: PAYOUT, recipient: RECIPIENT })
      expect(record).toMatchObject({
        deployment: { executor: EXECUTOR.address },
        relayerTip: "0",
        swapRelayerTip: COMMIT.relayerTip.toString(),
        stablecoinPayout: {
          executor: EXECUTOR.address,
          output,
          minOut: "89550000", // 0.5% under the quote
          daiForGas: GAS.toString(),
          minGasOut: "9500000000000000", // 5% under the quote
          wethAdapter: ADAPTERS.weth,
        },
      })
    },
  )

  it("stays on the stablecoin executor where the route's adapters are missing", async () => {
    const { options, stablecoin } = splitLeg(await plan(EXECUTOR, "USDT", { commit }))
    expect(options).toBeUndefined()
    expect(stablecoin?.payout).toMatchObject({ route: "USDT", minOut: 89_550_000n })
  })

  it("refuses a gas share the quote priced no ETH for", async () => {
    const unpriced = { ...commit, gasOut: undefined }
    await expect(plan(PAYOUT, "DAI", { commit: unpriced, daiForGas: GAS })).rejects.toMatchObject({
      code: "withdraw.swapFeeUnavailable",
    })
  })
})
