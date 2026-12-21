import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ETH_USD_FEED_DECIMALS } from "@obsidion/app-client/eth_usd_price_feed.js"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  decodeFunctionData,
  getAddress,
  hexToBytes,
  isAddressEqual,
  parseGwei,
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
} from "viem"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import { assertRouteOnExecutor } from "../../../src/oxide/holdings/holdingDeployment.js"
import { buildExecutorBridgeOut } from "../../../src/oxide/withdrawal/executorBridgeOut.js"
import {
  buildExecutorSwap,
  decodeExecutorSwap,
  quoteExecutorSwap,
  type ExecutorSwapArgs,
} from "../../../src/oxide/withdrawal/executorSwap.js"
import { decodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import { withMulticall } from "../../utils/withMulticall.js"

const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const ADAPTERS = {
  makerPsm: at(0xa1),
  curve: at(0xa2),
  across: at(0xa3),
  uniswapV3: at(0xa4),
  weth: at(0xa5),
}
const DEPLOYMENT = {
  executor: { id: "fea-multistep-v6", address: at(0xe0), adapters: ADAPTERS },
  portal: at(0xb0),
  token: MAINNET_DAI.toString() as Address,
  feeJar: at(0x6a),
}
const RECOVERY = at(0x7e)
const RECIPIENT = at(0x5e)
const NONCE = `0x${"9a".repeat(32)}` as Hex
const FEE = 10n ** 17n

const ARGS: ExecutorSwapArgs = {
  from: AztecAddress.ZERO,
  amount: 100n * 10n ** 18n,
  proverTip: 10n ** 16n,
  relayerTip: 10n ** 18n,
  fee: FEE,
  recipient: RECIPIENT,
  minOut: 3n * 10n ** 16n,
  recovery: { salt: Fr.random(), account: RECOVERY },
  nonce: NONCE,
}

describe("buildExecutorSwap", () => {
  it("pays the fee jar, then the PSM, Uniswap V3 and the unwrap to the recipient", () => {
    const { operation, payload } = buildExecutorSwap(DEPLOYMENT, ARGS)
    expect(payload.steps.map((step) => step.target)).toEqual([
      ADAPTERS.makerPsm,
      ADAPTERS.uniswapV3,
      ADAPTERS.weth,
    ])
    expect(decodeExecutorSwap(payload)).toEqual({
      recipient: RECIPIENT,
      minOut: ARGS.minOut,
      fee: FEE,
      wethAdapter: ADAPTERS.weth,
    })
    expect(decodeWithdrawalMemo(operation.recoveryMemo!)).toEqual({
      executorSwap: { nonce: NONCE },
    })
    expect(() =>
      assertRouteOnExecutor(
        { executor: DEPLOYMENT.executor.address, payload },
        DEPLOYMENT.executor,
        DEPLOYMENT.feeJar,
      ),
    ).not.toThrow()
  })

  it("reads a bridge-out's payload as no swap", () => {
    const { payload } = buildExecutorBridgeOut(DEPLOYMENT, {
      ...ARGS,
      token: "USDC",
      chainId: 42_161,
      acrossFee: 120_000n,
      conversionMinOut: 98_000_000n,
    })
    expect(decodeExecutorSwap(payload)).toBeUndefined()
  })
})

describe("quoteExecutorSwap", () => {
  const NOW = 1_800_000_000n
  const BALANCE_SLOT = 3n
  const FEED = at(0xfe)
  const AMOUNT = 100n * 10n ** 18n
  const PROVER_TIP = 10n ** 16n
  /** The pools' prices: the PSM pays USDC at par, and Uniswap pays ETH at USD 2,000. */
  const usdcFor = (dai: bigint) => dai / 10n ** 12n
  const ethFor = (usdc: bigint) => usdc * 5n * 10n ** 8n

  /**
   * An ETH/USD feed, adapters that pay at the pools' prices, and an executor whose simulated release
   * runs unless it `reverts`.
   */
  function fakeChain({ reverts = false } = {}) {
    /** The transfers each simulated release carried. */
    const simulated: { amount: bigint; recipient: string }[][] = []
    const readContract = async ({
      address: target,
      functionName,
      args = [],
      stateOverride,
    }: {
      address: Address
      functionName: string
      args?: readonly unknown[]
      stateOverride?: StateOverride
    }) => {
      switch (functionName) {
        case "latestRoundData":
          return [0n, 2_000n * 10n ** ETH_USD_FEED_DECIMALS, 0n, NOW, 0n]
        case "decimals":
          return isAddressEqual(target, FEED) ? 8 : 18
        case "balanceOf": {
          const wanted = mappingSlot(args[0] as Address, BALANCE_SLOT)
          const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
          return hit ? BigInt(hit.value) : 0n
        }
        default:
          throw new Error(`unexpected read ${functionName} on ${target}`)
      }
    }
    const simulateBlocks = async ({
      blocks: [block],
    }: {
      blocks: [{ stateOverrides: StateOverride; calls: { to: Address; data: Hex }[] }]
    }) => {
      // A step quote reads the payout's balance around the adapter's call.
      if (block.calls.length === 3) {
        const amountIn = BigInt(block.stateOverrides[0]!.stateDiff![0]!.value)
        const psm = isAddressEqual(block.calls[1]!.to, ADAPTERS.makerPsm)
        const out = psm ? usdcFor(amountIn) : ethFor(amountIn)
        return [
          {
            calls: [
              { status: "success", result: 0n },
              { status: "success" },
              { status: "success", result: out },
            ],
          },
        ]
      }
      const { args } = decodeFunctionData({ abi: MultiStepExecutorAbi, data: block.calls[0]!.data })
      if (args.length !== 4) throw new Error("not the executor's execute")
      simulated.push([...decodeMultiStepPayload(Buffer.from(hexToBytes(args[2]))).transfers])
      return [
        {
          calls: [
            reverts
              ? { status: "failure", error: new Error("WethAdapter__TransferFailed") }
              : { status: "success", gasUsed: 400_000n },
          ],
        },
      ]
    }
    const client = withMulticall({
      getChainId: async () => 1,
      readContract,
      simulateBlocks,
      getBlock: async () => ({ number: 7n, baseFeePerGas: parseGwei("10"), timestamp: NOW }),
      estimateMaxPriorityFeePerGas: async () => parseGwei("1"),
    }) as unknown as PublicClient
    return { client, simulated }
  }

  const quote = (client: PublicClient, amount = AMOUNT) =>
    quoteExecutorSwap(client, { feed: FEED }, DEPLOYMENT, {
      amount,
      proverTip: PROVER_TIP,
      fee: FEE,
      recipient: RECIPIENT,
    })

  it("pays the recipient the ETH the pools give for what the fee and both tips leave", async () => {
    const { client, simulated } = fakeChain()

    const { tip, amountOut } = await quote(client)

    expect(tip.relayerTip).toBeGreaterThan(0n)
    expect(amountOut).toBe(ethFor(usdcFor(AMOUNT - PROVER_TIP - FEE - tip.relayerTip)))
    expect(simulated.at(-1)?.[0]).toEqual({ amount: FEE, recipient: DEPLOYMENT.feeJar })
  })

  it("names no ETH when the release tip takes what the fee and the prover tip leave", async () => {
    const { client } = fakeChain()
    const { tip } = await quote(client)

    expect(await quote(client, tip.relayerTip + FEE + PROVER_TIP)).toEqual({
      tip: expect.anything(),
    })
  })

  it("refuses with `move.routeUnread` when the release reverts, as for a recipient that takes no ETH", async () => {
    await expect(quote(fakeChain({ reverts: true }).client)).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })
})
