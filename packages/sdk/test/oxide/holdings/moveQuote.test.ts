import { describe, expect, it } from "vitest"
import { MOVE_FEE_USD } from "@obsidion/core/constants"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import type { MultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { decodeFunctionData, hexToBytes } from "viem"
import type { Address, Hex, PublicClient, StateOverride } from "viem"
import { mappingSlot } from "../../../src/oxide/holdings/balanceSlot.js"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import type { HoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { bufferedMinOut, quoteMove } from "../../../src/oxide/holdings/moveQuote.js"
import { DAI, FEE_JAR, SKY_CONVERTER_ADAPTER, USDS, vaultHolding } from "./holdingFixtures.js"

const ONE = 10n ** 18n
/** Assets per share. */
const RATE = (105n * ONE) / 100n
/** The fee in shares at `RATE`, rounded up. */
const SHARE_FEE = (MOVE_FEE_USD * ONE + RATE - 1n) / RATE
const BALANCE_SLOT = 2n
const AMOUNT = 1_000n * ONE
const NO_MEMO = Buffer.alloc(0)
const BPS = 10_000n

/** What the executor's simulated `execute` runs: the amount it holds and its payload. */
function executed(data: Hex): { amount: bigint; payload: MultiStepPayload } {
  const { args } = decodeFunctionData({ abi: MultiStepExecutorAbi, data })
  if (args.length !== 4) throw new Error("not the executor's execute")
  const [, amount, payload] = args
  return { amount, payload: decodeMultiStepPayload(Buffer.from(hexToBytes(payload))) }
}

/** What the payload's tip and transfers leave its route. */
const routedBy = ({ amount, payload }: ReturnType<typeof executed>) =>
  payload.transfers.reduce((left, transfer) => left - transfer.amount, amount - payload.relayerTip)

/**
 * A USDS vault paying `RATE` per share, less its fees, and a route that runs unless it routes more
 * than `capacity`.
 */
function fakeChain({
  reverts = false,
  depositFeeBps = 0n,
  redeemFeeBps = 0n,
  capacity = undefined as bigint | undefined,
} = {}) {
  /** Each simulated `execute`. */
  const runs: ReturnType<typeof executed>[] = []
  const readContract = async ({
    address,
    functionName,
    args = [],
    stateOverride,
  }: {
    address: Address
    functionName: string
    args?: readonly unknown[]
    stateOverride?: StateOverride
  }) => {
    const [arg] = args as [bigint & Address]
    if (address === SKY_CONVERTER_ADAPTER) return functionName === "DAI" ? DAI : USDS
    switch (functionName) {
      case "decimals":
        return 18
      case "asset":
        return USDS
      case "balanceOf": {
        const wanted = mappingSlot(arg, BALANCE_SLOT)
        const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
        return hit ? BigInt(hit.value) : 0n
      }
      case "previewDeposit":
        return (((arg * ONE) / RATE) * (BPS - depositFeeBps)) / BPS
      case "previewRedeem":
        return (((arg * RATE) / ONE) * (BPS - redeemFeeBps)) / BPS
      case "convertToAssets":
        return (arg * RATE) / ONE
      default:
        throw new Error(`unexpected read ${functionName} on ${address}`)
    }
  }
  const simulateBlocks = async ({ blocks: [block] }: { blocks: [{ calls: [{ data: Hex }] }] }) => {
    const run = executed(block.calls[0].data)
    runs.push(run)
    const full = capacity !== undefined && routedBy(run) > capacity
    return [
      {
        calls: [
          reverts || full
            ? { status: "failure", error: new Error("ERC4626Adapter__InsufficientOutput") }
            : { status: "success", gasUsed: 400_000n },
        ],
      },
    ]
  }
  const getBlock = async () => {
    throw new Error("unexpected getBlock")
  }
  const client = { getChainId: async () => 1, readContract, simulateBlocks, getBlock }
  return { runs, client: client as unknown as PublicClient }
}

const holdingRoute = (client: PublicClient) =>
  readHoldingRoute(client, HOLDING_ADAPTERS, vaultHolding("DaiUsds"))

const quote = async (
  client: PublicClient,
  direction: "in" | "out",
  overrides: {
    amount?: bigint
    proverTip?: bigint
    bufferBps?: bigint
    recoveryMemo?: Buffer
    route?: HoldingRoute
  } = {},
) => {
  const { route = await holdingRoute(client), ...args } = overrides
  return quoteMove(client, route, { direction, amount: AMOUNT, recoveryMemo: NO_MEMO, ...args })
}

describe("quoteMove", () => {
  it("moving in, takes the fee in DAI and buffers the shares below the current rate", async () => {
    const quoted = await quote(fakeChain().client, "in", { proverTip: ONE })

    const routed = AMOUNT - ONE - MOVE_FEE_USD
    const shares = (routed * ONE) / RATE
    expect(quoted).toEqual({
      direction: "in",
      amount: AMOUNT,
      proverTip: ONE,
      fee: MOVE_FEE_USD,
      routed,
      conversionFee: 0n,
      conversionOut: routed,
      conversionMinOut: routed,
      expectedOut: shares,
      minOut: (shares * 9_990n) / 10_000n,
    })
  })

  it("moving out, takes the fee in shares at the vault's rate and takes the current rate", async () => {
    const quoted = await quote(fakeChain().client, "out")

    const routed = AMOUNT - SHARE_FEE
    expect(SHARE_FEE).toBeLessThan(MOVE_FEE_USD)
    // The shares the fee takes are worth the fee, and one share less is worth less.
    expect((SHARE_FEE * RATE) / ONE).toBeGreaterThanOrEqual(MOVE_FEE_USD)
    expect(((SHARE_FEE - 1n) * RATE) / ONE).toBeLessThan(MOVE_FEE_USD)
    expect(quoted).toMatchObject({
      fee: SHARE_FEE,
      routed,
      expectedOut: (routed * RATE) / ONE,
      minOut: (routed * RATE) / ONE,
    })
  })

  it.each([
    { direction: "in", fee: MOVE_FEE_USD },
    { direction: "out", fee: SHARE_FEE },
  ] as const)(
    "simulates the move $direction as its release runs: the fee to the jar, and no relayer tip",
    async ({ direction, fee }) => {
      const chain = fakeChain()
      const quoted = await quote(chain.client, direction, { proverTip: ONE })
      expect(chain.runs).toHaveLength(1)
      const [{ amount, payload }] = chain.runs as [ReturnType<typeof executed>]
      expect(amount).toBe(AMOUNT - ONE)
      expect(payload.relayerTip).toBe(0n)
      expect(payload.transfers).toEqual([{ amount: fee, recipient: FEE_JAR }])
      expect(routedBy({ amount, payload })).toBe(quoted.routed)
    },
  )

  it("floors a move into a vault with a deposit fee on the shares the deposit mints", async () => {
    const quoted = await quote(fakeChain({ depositFeeBps: 50n }).client, "in")
    const minted = (((quoted.routed * ONE) / RATE) * 9_950n) / BPS
    expect(quoted.expectedOut).toBe(minted)
    expect(quoted.minOut).toBeLessThanOrEqual(minted)
  })

  it("floors a move out of a vault with a redeem fee on the assets the redeem pays", async () => {
    const quoted = await quote(fakeChain({ redeemFeeBps: 50n }).client, "out")
    const paid = (((quoted.routed * RATE) / ONE) * 9_950n) / BPS
    expect(quoted.expectedOut).toBe(paid)
    expect(quoted.minOut).toBeLessThanOrEqual(paid)
  })

  it.each(["in", "out"] as const)(
    "quotes a move %s that fits what the vault takes once its fee is paid",
    async (direction) => {
      const room = await quote(fakeChain().client, direction)
      const quoted = await quote(fakeChain({ capacity: room.routed }).client, direction)
      expect(quoted.routed).toBe(room.routed)
      const over = fakeChain({ capacity: room.routed - 1n }).client
      await expect(quote(over, direction)).rejects.toMatchObject({ code: "move.routeUnread" })
    },
  )

  it("takes a buffer the caller gives", async () => {
    const quoted = await quote(fakeChain().client, "out", { bufferBps: 50n })
    expect(quoted.minOut).toBe((quoted.expectedOut * 9_950n) / 10_000n)
    expect(() => bufferedMinOut(ONE, 10_000n)).toThrow(RangeError)
  })

  it.each([
    { name: "the fee", direction: "in", amount: MOVE_FEE_USD, proverTip: 0n, tips: MOVE_FEE_USD },
    {
      name: "the fee in shares",
      direction: "out",
      amount: SHARE_FEE,
      proverTip: 0n,
      tips: SHARE_FEE,
    },
    {
      name: "the prover tip and the fee",
      direction: "in",
      amount: AMOUNT,
      proverTip: AMOUNT - MOVE_FEE_USD,
      tips: AMOUNT,
    },
  ] as const)("refuses an amount $name uses up", async ({ direction, amount, proverTip, tips }) => {
    const { client } = fakeChain()
    await expect(quote(client, direction, { amount, proverTip })).rejects.toMatchObject({
      code: "move.tipsExceedAmount",
      data: { tips: tips.toString() },
    })
  })

  it("refuses a move on a deployment without a fee jar", async () => {
    const { client } = fakeChain()
    const route = await holdingRoute(client)
    const { feeJar: _, ...base } = route.deployment.base
    const jarless = { ...route, deployment: { ...route.deployment, base } }
    await expect(quote(client, "in", { route: jarless })).rejects.toMatchObject({
      code: "config.invalid",
    })
  })

  it("reads a route that reverts as unread", async () => {
    await expect(quote(fakeChain({ reverts: true }).client, "in")).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })

  it("refuses a route whose recovery data a sponsored withdrawal cannot carry", async () => {
    await expect(
      quote(fakeChain().client, "in", { recoveryMemo: Buffer.alloc(2_000) }),
    ).rejects.toMatchObject({ code: "move.routeTooLong" })
  })
})
