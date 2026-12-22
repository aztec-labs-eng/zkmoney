// An ETH payout runs on the deployment's MultiStepExecutor where it has the swap's adapters.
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

const plan = (executor: unknown) =>
  planPayoutLeg(
    {
      oxideTuple: { read: async () => TUPLE },
      withdrawalExecutorAt: () => {
        throw new Error("the executor route reads no plain executor")
      },
      multiStepExecutor: async () => executor,
    } as never,
    async () => RECOVERER,
    "ETH",
    RECIPIENT,
    100n * 10n ** 18n,
    COMMIT,
    TUPLE,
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
