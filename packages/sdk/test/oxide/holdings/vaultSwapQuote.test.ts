import { describe, expect, it } from "vitest"
import { MOVE_FEE_USD } from "@obsidion/core/constants"
import { MultiStepExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import type { MultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import type { ConversionKind, Holding } from "@obsidion/core/oxide"
import { decodeFunctionData, getAddress, hexToBytes } from "viem"
import type { Address, Hex, PublicClient, StateOverride } from "viem"
import { mappingSlot } from "../../../src/oxide/holdings/balanceSlot.js"
import { HOLDING_ADAPTERS } from "../../../src/oxide/holdings/adapters.js"
import { readHoldingRoute } from "../../../src/oxide/holdings/holdingDeployment.js"
import { quoteMove } from "../../../src/oxide/holdings/moveQuote.js"
import { quoteVaultSwap } from "../../../src/oxide/holdings/vaultSwapQuote.js"
import { DAI, FEE_JAR, SKY_CONVERTER_ADAPTER, USDS, vaultHolding } from "./holdingFixtures.js"

const address = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const VAULT_A = address(0x7a0a)
const VAULT_B = address(0x7a0b)
const ONE = 10n ** 18n
const BPS = 10_000n
/** A's assets per share; B's are one for one. */
const RATE_A = (110n * ONE) / 100n
/** The fee in A's shares, rounded up. */
const FEE = (MOVE_FEE_USD * ONE + RATE_A - 1n) / RATE_A
const BALANCE_SLOT = 2n
const AMOUNT = 1_000n * ONE
const MEMO = Buffer.alloc(0)

const holding = (kind: ConversionKind, vault: Address, portal: number): Holding => {
  const base = vaultHolding(kind)
  return {
    ...base,
    held: { ...base.held, underlying: vault, token: vault, portal: address(portal) },
  }
}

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
 * Two vaults, B of `assetB`, and a route that reverts once it routes more than `capacity`.
 */
function fakeChain({ assetB = DAI, capacity = undefined as bigint | undefined } = {}) {
  /** Each simulated `execute`. */
  const runs: ReturnType<typeof executed>[] = []
  const readContract = async ({
    address: at,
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
    if (at === SKY_CONVERTER_ADAPTER) return functionName === "DAI" ? DAI : USDS
    const rate = at === VAULT_A ? RATE_A : ONE
    switch (functionName) {
      case "decimals":
        return 18
      case "asset":
        return at === VAULT_A ? DAI : assetB
      case "balanceOf": {
        const wanted = mappingSlot(arg, BALANCE_SLOT)
        const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
        return hit ? BigInt(hit.value) : 0n
      }
      case "previewDeposit":
        return (arg * ONE) / rate
      case "previewRedeem":
      case "convertToAssets":
        return (arg * rate) / ONE
      default:
        throw new Error(`unexpected read ${functionName} on ${at}`)
    }
  }
  const simulateBlocks = async ({ blocks: [block] }: { blocks: [{ calls: [{ data: Hex }] }] }) => {
    const run = executed(block.calls[0].data)
    runs.push(run)
    const full = capacity !== undefined && routedBy(run) > capacity
    return [
      {
        calls: [
          full
            ? { status: "failure", error: new Error("ERC4626Adapter__InsufficientOutput") }
            : { status: "success", gasUsed: 400_000n },
        ],
      },
    ]
  }
  const getBlock = async () => {
    throw new Error("unexpected getBlock")
  }
  const client = { runs, getChainId: async () => 1, readContract, simulateBlocks, getBlock }
  return client as unknown as PublicClient & { runs: ReturnType<typeof executed>[] }
}

async function routes(client: PublicClient, b: ConversionKind = "None") {
  return {
    from: await readHoldingRoute(client, HOLDING_ADAPTERS, holding("None", VAULT_A, 0x900a)),
    to: await readHoldingRoute(client, HOLDING_ADAPTERS, holding(b, VAULT_B, 0x900b)),
  }
}

const quote = async (client: PublicClient, b: ConversionKind = "None", recoveryMemo = MEMO) => {
  const { from, to } = await routes(client, b)
  return quoteVaultSwap(client, from, to, { amount: AMOUNT, recoveryMemo })
}

describe("quoteVaultSwap", () => {
  it("takes the fee in the source's shares as a move out does, and floors each step on what it leaves", async () => {
    const client = fakeChain()
    const quoted = await quote(client)
    const { from } = await routes(client)
    const out = await quoteMove(client, from, {
      direction: "out",
      amount: AMOUNT,
      recoveryMemo: MEMO,
    })
    expect(quoted.fee).toBe(FEE)
    expect(out.fee).toBe(FEE)
    const routed = AMOUNT - FEE
    const redeemed = (routed * RATE_A) / ONE
    expect(quoted).toMatchObject({
      amount: AMOUNT,
      routed,
      redeemMinOut: redeemed,
      // One asset: the redeem's asset goes straight into the deposit.
      baseMinOut: 0n,
      assetOut: redeemed,
      assetMinOut: redeemed,
      expectedOut: redeemed,
      minOut: (redeemed * 9_990n) / BPS,
    })
  })

  it("simulates the swap as its release runs: the fee to the source's jar, and no relayer tip", async () => {
    const client = fakeChain()
    const quoted = await quote(client)
    expect(client.runs).toHaveLength(1)
    const [{ amount, payload }] = client.runs as [ReturnType<typeof executed>]
    expect(amount).toBe(AMOUNT)
    expect(payload.relayerTip).toBe(0n)
    expect(payload.transfers).toEqual([{ amount: FEE, recipient: FEE_JAR }])
    expect(routedBy({ amount, payload })).toBe(quoted.routed)
  })

  it("floors both conversions between vaults of different assets", async () => {
    const quoted = await quote(fakeChain({ assetB: USDS }), "DaiUsds")
    const redeemed = ((AMOUNT - FEE) * RATE_A) / ONE
    // Sky's converter swaps DAI and USDS one for one.
    expect(quoted).toMatchObject({
      redeemMinOut: redeemed,
      baseMinOut: redeemed,
      assetMinOut: redeemed,
      minOut: (redeemed * 9_990n) / BPS,
    })
  })

  it("quotes a swap whose route runs, and refuses one whose route reverts", async () => {
    const room = await quote(fakeChain())
    expect((await quote(fakeChain({ capacity: room.routed }))).routed).toBe(room.routed)
    await expect(quote(fakeChain({ capacity: room.routed - 1n }))).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })

  it("refuses a swap whose recovery data outgrows a sponsored withdrawal before it reads L1", async () => {
    const client = fakeChain()
    await expect(quote(client, "None", Buffer.alloc(2_000))).rejects.toMatchObject({
      code: "move.routeTooLong",
    })
    expect(client.runs).toEqual([])
  })

  it("refuses an amount the fee takes all of, and none before it reads L1", async () => {
    const client = fakeChain()
    const { from, to } = await routes(client)
    const quoting = (amount: bigint) =>
      quoteVaultSwap(client, from, to, { amount, recoveryMemo: MEMO })
    await expect(quoting(0n)).rejects.toMatchObject({
      code: "move.tipsExceedAmount",
      data: { tips: "0" },
    })
    await expect(quoting(FEE)).rejects.toMatchObject({
      code: "move.tipsExceedAmount",
      data: { tips: FEE.toString() },
    })
    expect(client.runs).toEqual([])
  })

  it("refuses a swap out of a deployment without a fee jar", async () => {
    const client = fakeChain()
    const { from, to } = await routes(client)
    const { feeJar: _, ...held } = from.deployment.held
    const jarless = { ...from, deployment: { ...from.deployment, held } }
    await expect(
      quoteVaultSwap(client, jarless, to, { amount: AMOUNT, recoveryMemo: MEMO }),
    ).rejects.toMatchObject({ code: "config.invalid" })
  })
})
