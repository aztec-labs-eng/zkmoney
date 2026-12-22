import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ETH_USD_FEED_DECIMALS } from "@obsidion/app-client/eth_usd_price_feed.js"
import { AcrossAdapterAbi, MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import {
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  hexToBytes,
  isAddressEqual,
  parseGwei,
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
} from "viem"
import { mappingSlot } from "../../../src/oxide/tip/balanceSlot.js"
import { assertRouteOnExecutor } from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  ACROSS_ETH_OUTPUTS,
  buildExecutorEthBridge,
  decodeExecutorEthBridge,
  quoteExecutorEthBridge,
  type ExecutorEthBridgeArgs,
} from "../../../src/oxide/withdrawal/executorEthBridge.js"
import { decodeExecutorBridgeOut } from "../../../src/oxide/withdrawal/executorBridgeOut.js"
import { decodeExecutorUnwrap } from "../../../src/oxide/withdrawal/executorUnwrap.js"
import { decodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import { withMulticall } from "../../utils/withMulticall.js"

const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const WETH = getAddress("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2")
const ACROSS = at(0xa3)
const DEPLOYMENT = {
  executor: { id: "fea-multistep-v6", address: at(0xe0), adapters: { across: ACROSS } },
  portal: at(0xb0),
  token: WETH,
  feeJar: at(0x6a),
}
const RECOVERY = at(0x7e)
const REFUND = at(0x5a)
const RECIPIENT = at(0x5e)
const NONCE = `0x${"9a".repeat(32)}` as Hex
const ONE = 10n ** 18n
const FEE = 7n * 10n ** 13n
const BASE = 8453

const args = (over: Partial<ExecutorEthBridgeArgs> = {}): ExecutorEthBridgeArgs => ({
  chainId: BASE,
  recipient: RECIPIENT,
  acrossFee: 10n ** 13n,
  refundTo: REFUND,
  from: AztecAddress.ZERO,
  amount: ONE,
  proverTip: 0n,
  relayerTip: 3n * 10n ** 14n,
  fee: FEE,
  recovery: { salt: Fr.random(), account: RECOVERY },
  nonce: NONCE,
  ...over,
})

describe("buildExecutorEthBridge", () => {
  it("pays the fee jar, then deposits the rest to Across for Base's WETH, refunded to the refund address", () => {
    const { operation, payload } = buildExecutorEthBridge(DEPLOYMENT, args())

    expect(payload.transfers).toEqual([{ amount: FEE, recipient: DEPLOYMENT.feeJar }])
    expect(payload.remainderRecipient).toBe(ACROSS)
    const deposit = decodeFunctionData({ abi: AcrossAdapterAbi, data: payload.steps[0]!.data })
    expect(deposit.args[0]).toMatchObject({
      inputToken: WETH,
      outputToken: getAddress(ACROSS_ETH_OUTPUTS[BASE]!),
      outputDecimals: 18,
      destinationChainId: BigInt(BASE),
      recipient: RECIPIENT,
      depositor: REFUND,
      fee: 10n ** 13n,
    })
    expect(decodeWithdrawalMemo(operation.recoveryMemo)).toEqual({
      executorBridge: { nonce: NONCE },
    })
    expect(() =>
      assertRouteOnExecutor(
        { executor: DEPLOYMENT.executor.address, payload },
        DEPLOYMENT.executor,
        DEPLOYMENT.feeJar,
      ),
    ).not.toThrow()
  })

  it("reads back what it built, and as no other route", () => {
    const { payload } = buildExecutorEthBridge(DEPLOYMENT, args())

    expect(decodeExecutorEthBridge(payload, DEPLOYMENT.feeJar)).toEqual({
      chainId: BASE,
      recipient: RECIPIENT,
      acrossFee: 10n ** 13n,
      refundTo: REFUND,
      fee: FEE,
    })
    expect(decodeExecutorBridgeOut(payload, DEPLOYMENT.feeJar)).toBeUndefined()
    expect(decodeExecutorUnwrap(payload, DEPLOYMENT.feeJar)).toBeUndefined()
  })

  it.each([
    { name: "a chain Across pays no ether on", over: { chainId: 137 } },
    { name: "a zero refund address", over: { refundTo: at(0) } },
  ])("refuses $name", ({ over }) => {
    expect(() => buildExecutorEthBridge(DEPLOYMENT, args(over))).toThrow()
  })
})

describe("decodeExecutorEthBridge", () => {
  const { payload } = buildExecutorEthBridge(DEPLOYMENT, args())
  const [step] = payload.steps
  const deposit = decodeFunctionData({ abi: AcrossAdapterAbi, data: step!.data }).args[0]
  const withOutput = (outputToken: Address) => ({
    ...payload,
    steps: [
      {
        ...step!,
        data: encodeFunctionData({
          abi: AcrossAdapterAbi,
          functionName: "acrossDeposit",
          args: [{ ...deposit, outputToken }],
        }),
      },
    ],
  })

  it.each([
    { name: "a fee paid to another address", payload, jar: at(0x99) },
    {
      name: "a second step",
      payload: { ...payload, steps: [step!, step!] },
      jar: DEPLOYMENT.feeJar,
    },
    {
      name: "an output token other than the chain's WETH",
      payload: withOutput(at(0x77)),
      jar: DEPLOYMENT.feeJar,
    },
  ])("reads $name as no ether bridge-out", ({ payload, jar }) => {
    expect(decodeExecutorEthBridge(payload, jar)).toBeUndefined()
  })
})

describe("quoteExecutorEthBridge", () => {
  const NOW = 1_800_000_000n
  const BALANCE_SLOT = 3n
  const FEED = at(0xfe)
  const MIN = 10n ** 16n
  const MAX = 100n * ONE

  afterEach(() => vi.unstubAllGlobals())

  /**
   * Across's limits and suggested fees for WETH to Base: 0.0005 ETH of percentage fee and 0.00001
   * of gas.
   */
  const acrossFees = (asked: string[] = []) =>
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url)
      if (url.includes("/limits?")) {
        return Response.json({ minDeposit: MIN.toString(), maxDeposit: MAX.toString() })
      }
      return Response.json({
        totalRelayFee: { total: "510000000000000" },
        relayerGasFee: { total: "10000000000000" },
        limits: { minDeposit: MIN.toString(), maxDeposit: MAX.toString() },
        inputToken: { decimals: 18 },
        outputToken: { decimals: 18 },
        estimatedFillTimeSec: 2,
      })
    })
  const ACROSS_FEE = 500_000_000_000_000n + 2n * 10_000_000_000_000n

  /** An ETH/USD feed, and an executor whose simulated release runs unless it `reverts`. */
  function fakeChain({ reverts = false } = {}) {
    const deposited: bigint[] = []
    const readContract = async ({
      address: target,
      functionName,
      args: callArgs = [],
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
          const wanted = mappingSlot(callArgs[0] as Address, BALANCE_SLOT)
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
      blocks: [{ calls: [{ data: Hex }] }]
    }) => {
      const { args: call } = decodeFunctionData({
        abi: MultiStepExecutorAbi,
        data: block.calls[0].data,
      })
      if (call.length !== 4) throw new Error("not the executor's execute")
      const payload = decodeMultiStepPayload(Buffer.from(hexToBytes(call[2])))
      deposited.push(
        decodeFunctionData({ abi: AcrossAdapterAbi, data: payload.steps[0]!.data }).args[0].fee,
      )
      return [
        {
          calls: [
            reverts
              ? { status: "failure", error: new Error("AcrossAdapter__AmountNotAboveFee") }
              : { status: "success", gasUsed: 180_000n },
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
    return { client, deposited }
  }

  const quote = (client: PublicClient, amount: bigint) =>
    quoteExecutorEthBridge(client, { feed: FEED }, DEPLOYMENT, {
      chainId: BASE,
      amount,
      proverTip: 0n,
      fee: FEE,
      acrossApiUrl: "https://across.test/api",
    })

  it("pays what the tip, the fee and Across's fee with twice its gas leave, and simulates that fee", async () => {
    const asked: string[] = []
    acrossFees(asked)
    const { client, deposited } = fakeChain()

    const { tip, acrossFee, amountOut, fillSeconds } = await quote(client, ONE)

    expect(acrossFee).toBe(ACROSS_FEE)
    expect(deposited.at(-1)).toBe(ACROSS_FEE)
    expect(amountOut).toBe(ONE - tip.relayerTip - FEE - ACROSS_FEE)
    expect(fillSeconds).toBe(2)
    const fees = asked.find((url) => url.includes("/suggested-fees?"))!
    expect(fees).toContain("https://across.test/api/suggested-fees")
    expect(fees).toContain(`outputToken=${ACROSS_ETH_OUTPUTS[BASE]}`)
    expect(new URL(fees).searchParams.get("amount")).toBe((ONE - FEE).toString())
  })

  it("names no amount when the fees leave nothing", async () => {
    acrossFees()
    expect((await quote(fakeChain().client, FEE)).amountOut).toBeUndefined()
  })

  it.each([
    { name: "under Across's least, naming the least burn", amount: 8n * 10n ** 15n, data: "least" },
    { name: "over Across's most, naming the most burn", amount: 2n * MAX, data: "most" },
  ])("refuses a deposit $name", async ({ amount, data }) => {
    acrossFees()
    const error = await quote(fakeChain().client, amount).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: "withdraw.bridgeOutOfRange" })
    const named = BigInt((error as { data: Record<string, string> }).data[data]!)
    const { tip } = await quote(fakeChain().client, ONE)
    const bound = data === "least" ? MIN : MAX
    expect(named).toBe(bound + tip.relayerTip + FEE)
  })

  it("prices an amount under Across's least at the least, which Across refuses to price", async () => {
    const asked: string[] = []
    acrossFees(asked)
    await expect(quote(fakeChain().client, 8n * 10n ** 15n)).rejects.toMatchObject({
      code: "withdraw.bridgeOutOfRange",
    })
    const fees = asked.find((url) => url.includes("/suggested-fees?"))!
    expect(new URL(fees).searchParams.get("amount")).toBe(MIN.toString())
  })

  it("refuses with `move.routeUnread` when the release reverts", async () => {
    acrossFees()
    await expect(quote(fakeChain({ reverts: true }).client, ONE)).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })
})
