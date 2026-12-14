import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ETH_USD_FEED_DECIMALS } from "@obsidion/app-client/eth_usd_price_feed.js"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { decodeFunctionData, getAddress, hexToBytes, isAddressEqual, parseGwei } from "viem"
import type { Address, Hex, PublicClient, StateOverride } from "viem"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import { assertRouteOnExecutor } from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  buildExecutorUnwrap,
  decodeExecutorUnwrap,
  quoteExecutorUnwrap,
  type ExecutorRouteDeployment,
  type ExecutorUnwrapArgs,
} from "../../../src/oxide/withdrawal/executorUnwrap.js"
import { decodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import { EXECUTOR, MAIN_PORTAL, MULTI_STEP } from "../holdings/holdingFixtures.js"
import { withMulticall } from "../../utils/withMulticall.js"

const address = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
const WETH = address("c0")
const WETH_ADAPTER = address("ad")
const JAR = address("6a")
const RECIPIENT = address("b0")
const FEED = address("fe")
const NONCE = `0x${"77".repeat(32)}` as Hex
const ONE = 10n ** 18n
const FEE = 7n * 10n ** 13n

const DEPLOYMENT: ExecutorRouteDeployment = {
  executor: { ...MULTI_STEP, adapters: { ...MULTI_STEP.adapters, weth: WETH_ADAPTER } },
  portal: MAIN_PORTAL,
  token: WETH,
  feeJar: JAR,
}

const unwrap = (over: Partial<ExecutorUnwrapArgs> = {}) =>
  buildExecutorUnwrap(DEPLOYMENT, {
    from: AztecAddress.fromNumberUnsafe(2),
    amount: ONE,
    proverTip: 0n,
    relayerTip: 3n,
    fee: FEE,
    recipient: RECIPIENT,
    recovery: { salt: new Fr(3n), account: address("0a") },
    nonce: NONCE,
    ...over,
  })

describe("buildExecutorUnwrap", () => {
  it("burns to the executor a route that pays the fee jar, then unwraps the rest to the recipient", () => {
    const { operation, payload } = unwrap()

    expect(operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
    expect(payload.relayerTip).toBe(3n)
    expect(payload.transfers).toEqual([{ amount: FEE, recipient: JAR }])
    expect(decodeExecutorUnwrap(payload, JAR)).toEqual({
      recipient: RECIPIENT,
      fee: FEE,
    })
    expect(decodeWithdrawalMemo(operation.recoveryMemo)).toEqual({
      executorUnwrap: { nonce: NONCE },
    })
    expect(() =>
      assertRouteOnExecutor({ executor: EXECUTOR, payload }, DEPLOYMENT.executor, JAR),
    ).not.toThrow()
  })

  it("pays the fee jar nothing when the unwrap takes no fee", () => {
    const { payload } = unwrap({ fee: 0n })

    expect(payload.transfers).toEqual([])
    expect(decodeExecutorUnwrap(payload, undefined)).toMatchObject({ fee: 0n })
  })
})

describe("decodeExecutorUnwrap", () => {
  const { payload } = unwrap()
  const [step] = payload.steps
  const stranger = address("99")

  it.each([
    { name: "a fee paid to another address", payload, jar: stranger },
    { name: "a fee where the deployment has no fee jar", payload, jar: undefined },
    {
      name: "a second transfer",
      payload: { ...payload, transfers: [...payload.transfers, { amount: 1n, recipient: JAR }] },
      jar: JAR,
    },
    { name: "a second step", payload: { ...payload, steps: [step!, step!] }, jar: JAR },
    { name: "no step", payload: { ...payload, steps: [] }, jar: JAR },
    {
      name: "a step that is not the unwrap",
      payload: { ...payload, steps: [{ ...step!, data: "0xdeadbeef" as Hex }] },
      jar: JAR,
    },
  ])("reads $name as no unwrap", ({ payload, jar }) => {
    expect(decodeExecutorUnwrap(payload, jar)).toBeUndefined()
  })
})

describe("quoteExecutorUnwrap", () => {
  const NOW = 1_800_000_000n
  const BALANCE_SLOT = 3n

  /** An ETH/USD feed and an executor whose simulated `execute` runs unless it `reverts`. */
  function fakeChain({ reverts = false } = {}) {
    /** The transfers each simulated payload carried. */
    const simulated: { amount: bigint; recipient: string }[][] = []
    /** The amount each simulated release ran on. */
    const executed: bigint[] = []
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
      blocks: [{ calls: [{ data: Hex }] }]
    }) => {
      const { args } = decodeFunctionData({ abi: MultiStepExecutorAbi, data: block.calls[0].data })
      if (args.length !== 4) throw new Error("not the executor's execute")
      simulated.push([...decodeMultiStepPayload(Buffer.from(hexToBytes(args[2]))).transfers])
      executed.push(args[1])
      return [
        {
          calls: [
            reverts
              ? { status: "failure", error: new Error("WethAdapter__TransferFailed") }
              : { status: "success", gasUsed: 150_000n },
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
    return { client, simulated, executed }
  }

  const quote = (client: PublicClient, amount: bigint) =>
    quoteExecutorUnwrap(client, { feed: FEED }, DEPLOYMENT, {
      amount,
      proverTip: 0n,
      fee: FEE,
      recipient: RECIPIENT,
    })

  it("pays the recipient what the relayer's tip and the fee leave, simulating the fee's transfer", async () => {
    const { client, simulated } = fakeChain()

    const { tip, amountOut } = await quote(client, ONE)

    expect(tip.relayerTip).toBeGreaterThan(0n)
    expect(amountOut).toBe(ONE - tip.relayerTip - FEE)
    expect(simulated.at(-1)).toEqual([{ amount: FEE, recipient: JAR }])
  })

  it("names no amount when the tip and the fee leave nothing", async () => {
    const { client } = fakeChain()
    const { tip } = await quote(client, ONE)

    expect(await quote(client, tip.relayerTip + FEE)).toEqual({ tip: expect.anything() })
    expect((await quote(client, tip.relayerTip + FEE + 1n)).amountOut).toBe(1n)
  })

  it("prices an amount the fee swallows on one it leaves some of, and names no amount", async () => {
    const { client, executed } = fakeChain()

    expect(await quote(client, FEE)).toEqual({ tip: expect.anything() })
    expect(executed.at(-1)).toBeGreaterThan(FEE)
  })

  it("refuses with `move.routeUnread` when the release reverts, as for a recipient that takes no ETH", async () => {
    await expect(quote(fakeChain({ reverts: true }).client, ONE)).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })
})
