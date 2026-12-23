import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_WETH } from "@obsidion/l1-contracts/deposit_tokens.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { decodeFunctionData, getAddress, hexToBytes } from "viem"
import type { Address, Hex, PublicClient, StateOverride } from "viem"
import { mappingSlot } from "../../../src/oxide/holdings/balanceSlot.js"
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
const WETH = getAddress(MAINNET_WETH.toString())
const WETH_ADAPTER = address("ad")
const JAR = address("6a")
const RECIPIENT = address("b0")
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
    fee: FEE,
    recipient: RECIPIENT,
    recovery: { salt: new Fr(3n), account: address("0a") },
    nonce: NONCE,
    ...over,
  })

describe("buildExecutorUnwrap", () => {
  it("burns to the executor a route that tips no relayer and pays the fee jar, then unwraps the rest to the recipient", () => {
    const { operation, payload, measured } = unwrap()

    expect(operation.executor.toString()).toBe(EXECUTOR.toLowerCase())
    expect(measured).toBe("ETH_FROM_WETH")
    expect(payload.relayerTip).toBe(0n)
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

  it("names no measured release for a token its gas was not measured with", () => {
    const built = buildExecutorUnwrap(
      { ...DEPLOYMENT, token: address("c0") },
      {
        from: AztecAddress.fromNumberUnsafe(2),
        amount: ONE,
        proverTip: 0n,
        fee: FEE,
        recipient: RECIPIENT,
        recovery: { salt: new Fr(3n), account: address("0a") },
        nonce: NONCE,
      },
    )
    expect(built.measured).toBe(undefined)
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
  const BALANCE_SLOT = 3n

  /** An executor whose simulated `execute` runs unless it `reverts`. */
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
      if (functionName !== "balanceOf")
        throw new Error(`unexpected read ${functionName} on ${target}`)
      const wanted = mappingSlot(args[0] as Address, BALANCE_SLOT)
      const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
      return hit ? BigInt(hit.value) : 0n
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
    }) as unknown as PublicClient
    return { client, simulated, executed }
  }

  const quote = (client: PublicClient, amount: bigint) =>
    quoteExecutorUnwrap(client, DEPLOYMENT, {
      amount,
      proverTip: 0n,
      fee: FEE,
      recipient: RECIPIENT,
    })

  it("pays the recipient what the fee leaves, simulating the fee's transfer on the whole amount", async () => {
    const { client, simulated, executed } = fakeChain()

    const { amountOut } = await quote(client, ONE)

    expect(amountOut).toBe(ONE - FEE)
    expect(simulated.at(-1)).toEqual([{ amount: FEE, recipient: JAR }])
    expect(executed.at(-1)).toBe(ONE)
  })

  it("names no amount when the fee leaves nothing, and runs no simulation", async () => {
    const { client, simulated } = fakeChain()

    expect(await quote(client, FEE)).toEqual({})
    expect(simulated).toEqual([])
    expect((await quote(client, FEE + 1n)).amountOut).toBe(1n)
  })

  it("refuses with `move.routeUnread` when the release reverts, as for a recipient that takes no ETH", async () => {
    await expect(quote(fakeChain({ reverts: true }).client, ONE)).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })
})
