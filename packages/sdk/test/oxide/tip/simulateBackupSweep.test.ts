/** A rotation sweep run as the relayer runs it, over a fake executor and subsidy. */
import { describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { OperationExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { LegacyOperationExecutorAbi } from "@obsidion/l1-contracts/legacy_operation_executor.js"
import { L1OperationCondition } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import {
  encodeFunctionResult,
  getAbiItem,
  numberToHex,
  parseGwei,
  toFunctionSelector,
  type Address,
  type Hex,
  type StateOverride,
} from "viem"
import {
  RevertingSweepError,
  simulateBackupSweep,
} from "../../../src/oxide/tip/l1OperationQuote.js"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import { withMulticall } from "../../utils/withMulticall.js"

const addr = (tag: string) => `0x${tag.padStart(40, "0")}` as Address
const EXECUTOR = addr("e0")
const SUBSIDY = addr("5b5")
const TOKEN = addr("70")
const PAYOUT_TOKEN = addr("7a")
const SIPA = addr("51a")
const SENDER = addr("b0b")
const TOKEN_SLOT = 2n
const BLOCK = {
  number: 7n,
  baseFeePerGas: parseGwei("10"),
  timestamp: 1_800_000_000n,
  gasLimit: 30_000_000n,
}
const FUNDING = 3n * 10n ** 18n
const OPERATION = {
  target: EthAddress.fromString(SUBSIDY),
  payoutToken: EthAddress.fromString(PAYOUT_TOKEN),
  calldata: Buffer.from("abcdef", "hex"),
  condition: L1OperationCondition.immediate(),
}

interface SimulatedCall {
  to: Address
  functionName: string
  args: readonly unknown[]
}

/** A chain with no price feed: a read of one fails the test. */
function fakeClient(opts: { payout: bigint; legacy?: boolean; reverts?: boolean }) {
  const { payout, legacy = false, reverts = false } = opts
  const abi = legacy ? LegacyOperationExecutorAbi : OperationExecutorAbi
  const selector = toFunctionSelector(getAbiItem({ abi, name: "execute" }))
  return withMulticall({
    getCode: vi.fn(async () => `0x6080${selector.slice(2)}` as Hex),
    readContract: vi.fn(
      async ({
        functionName,
        args,
        stateOverride,
      }: {
        functionName: string
        args?: readonly unknown[]
        stateOverride?: StateOverride
      }) => {
        if (functionName !== "balanceOf") throw new Error(`unexpected read ${functionName}`)
        const wanted = mappingSlot(args![0] as Address, TOKEN_SLOT)
        const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
        return hit ? BigInt(hit.value) : 0n
      },
    ),
    getBlock: vi.fn(async () => BLOCK),
    estimateMaxPriorityFeePerGas: vi.fn(async () => parseGwei("1")),
    simulateBlocks: vi.fn(async () => [
      {
        calls: [
          reverts
            ? { status: "failure", error: new Error("SIPA__SweepBelowCharges"), gasUsed: 0n }
            : {
                status: "success",
                result: payout,
                gasUsed: 500_000n,
                data: encodeFunctionResult({ abi, functionName: "execute", result: payout }),
                logs: [],
              },
        ],
      },
    ]),
  })
}

const simulate = (client: ReturnType<typeof fakeClient>) =>
  simulateBackupSweep(client as unknown as Parameters<typeof simulateBackupSweep>[0], {
    operation: OPERATION,
    executor: EXECUTOR,
    sender: SENDER,
    sipa: SIPA,
    token: TOKEN,
    funding: FUNDING,
  })

const simulated = (client: ReturnType<typeof fakeClient>) =>
  client.simulateBlocks.mock.calls.map(
    ([request]) =>
      (request as { blocks: { stateOverrides: StateOverride; calls: SimulatedCall[] }[] })
        .blocks[0]!,
  )

describe("simulateBackupSweep", () => {
  it("runs the executor once over the funded SIPA, demanding no payout, and answers the payout", async () => {
    const client = fakeClient({ payout: 7n })

    expect(await simulate(client)).toBe(7n)

    const runs = simulated(client)
    expect(runs).toHaveLength(1)
    const call = runs[0]!.calls[0]!
    expect([call.to, call.functionName]).toEqual([EXECUTOR, "execute"])
    expect(call.args).toEqual([SUBSIDY, "0xabcdef", PAYOUT_TOKEN, 0n, 0n, 0n])
    expect(runs[0]!.stateOverrides).toContainEqual({
      address: TOKEN,
      stateDiff: [
        { slot: mappingSlot(SIPA, TOKEN_SLOT), value: numberToHex(FUNDING, { size: 32 }) },
      ],
    })
  })

  it("calls a four-argument executor with four arguments", async () => {
    const client = fakeClient({ payout: 10n ** 21n, legacy: true })
    expect(await simulate(client)).toBe(10n ** 21n)
    expect(simulated(client)[0]!.calls[0]!.args).toHaveLength(4)
  })

  it("refuses a sweep that reverts as a reverting sweep", async () => {
    const run = simulate(fakeClient({ payout: 0n, reverts: true }))
    await expect(run).rejects.toThrow(/does not run: SIPA__SweepBelowCharges/)
    await expect(run).rejects.toBeInstanceOf(RevertingSweepError)
  })
})
