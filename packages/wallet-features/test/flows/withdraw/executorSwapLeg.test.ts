// An ETH, USDC, USDT or gas-share payout runs on the deployment's MultiStepExecutor where it has the route's adapters.
import { describe, expect, it } from "vitest"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { getAddress } from "viem"
import { planPayoutLeg } from "../../../src/flows/withdraw/withdrawGateway"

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
const COMMIT = { amountOut: 3n * 10n ** 16n, decimals: 18 }

const GAS = 5n * 10n ** 18n

const plan = (
  executor: unknown,
  output: "DAI" | "USDC" | "USDT" | "ETH" = "ETH",
  over: { commit?: object; daiForGas?: bigint; proverTip?: bigint } = {},
) =>
  planPayoutLeg(
    {
      oxideTuple: { read: async () => TUPLE },
      multiStepExecutor: async () => executor,
    } as never,
    async () => RECOVERER,
    output,
    RECIPIENT,
    100n * 10n ** 18n,
    { ...COMMIT, ...over.commit },
    TUPLE,
    over.proverTip,
    over.daiForGas,
  )

describe("planPayoutLeg for ETH", () => {
  it("runs the swap on the executor, under the quote's floor, as the release it was measured as", async () => {
    const leg = await plan(EXECUTOR)
    expect(leg).toMatchObject({
      multiStep: { executor: EXECUTOR, measured: "ETH_FROM_DAI" },
      fee: WITHDRAWAL_FEES.dai,
      proverTip: 0n,
      record: {
        swapEstimatedOut: COMMIT.amountOut.toString(),
        executorSwap: {
          executor: EXECUTOR.address,
          minOut: "29400000000000000", // 2% under the quote
          wethAdapter: ADAPTERS.weth,
        },
      },
    })
    expect(leg?.record).not.toHaveProperty("swapRelayerTip")
  })

  it("keeps a faster withdrawal's price apart from the fee, at the same measured release", async () => {
    expect(await plan(EXECUTOR, "ETH", { proverTip: 4n * 10n ** 17n })).toMatchObject({
      multiStep: { measured: "ETH_FROM_DAI" },
      fee: WITHDRAWAL_FEES.dai,
      proverTip: 4n * 10n ** 17n,
    })
  })
})

describe("planPayoutLeg for a swapped payout", () => {
  const PAYOUT = { ...EXECUTOR, adapters: { ...ADAPTERS, curve: at(0xa2) } }
  const commit = { amountOut: 90_000_000n, decimals: 6, gasOut: 10n ** 16n }

  it.each([
    ["USDC", "USDC_WITH_GAS"],
    ["USDT", "USDT_WITH_GAS"],
  ] as const)(
    "puts %s's floor and the gas share's under the quote, measured as %s",
    async (output, measured) => {
      expect(await plan(PAYOUT, output, { commit, daiForGas: GAS })).toMatchObject({
        multiStep: { executor: PAYOUT, recipient: RECIPIENT, measured },
        fee: WITHDRAWAL_FEES.dai,
        record: {
          stablecoinPayout: {
            executor: EXECUTOR.address,
            output,
            minOut: "89550000", // 0.5% under the quote
            daiForGas: GAS.toString(),
            minGasOut: "9500000000000000", // 5% under the quote
            wethAdapter: ADAPTERS.weth,
          },
        },
      })
    },
  )

  it.each([
    ["USDC", 0n, "USDC"],
    ["USDT", 0n, "USDT"],
    ["DAI", GAS, "DAI_WITH_GAS"],
  ] as const)(
    "measures a %s payout with a gas share of %d as %s",
    async (output, daiForGas, measured) => {
      const leg = await plan(PAYOUT, output, { commit, daiForGas })
      expect(leg?.multiStep.measured).toBe(measured)
    },
  )

  it("refuses a payout whose adapters the deployment lacks", async () => {
    await expect(plan(EXECUTOR, "USDT", { commit })).rejects.toMatchObject({
      code: "config.invalid",
    })
  })

  it("refuses a gas share the quote priced no ETH for", async () => {
    const unpriced = { ...commit, gasOut: undefined }
    await expect(plan(PAYOUT, "DAI", { commit: unpriced, daiForGas: GAS })).rejects.toMatchObject({
      code: "withdraw.swapFeeUnavailable",
    })
  })
})
