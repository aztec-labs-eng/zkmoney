import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ETH_USD_FEED_DECIMALS } from "@obsidion/app-client/eth_usd_price_feed.js"
import {
  AcrossAdapterAbi,
  MakerPsmAdapterAbi,
  MultiStepExecutorAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import { predictRecoveryEscrow } from "@obsidion/l1-contracts/recovery_escrow.js"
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
import { mappingSlot } from "../../../src/oxide/tip/balanceSlot.js"
import { assertRouteOnExecutor } from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  stableConversionMinOut,
  buildExecutorBridgeOut,
  decodeExecutorBridgeOut,
  quoteExecutorBridgeOut,
  type ExecutorBridgeOutArgs,
} from "../../../src/oxide/withdrawal/executorBridgeOut.js"
import { decodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import { withMulticall } from "../../utils/withMulticall.js"

const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const ADAPTERS = { makerPsm: at(0xa1), curve: at(0xa2), across: at(0xa3) }
const DEPLOYMENT = {
  executor: {
    id: "fea-multistep-v6",
    address: at(0xe0),
    adapters: ADAPTERS,
    recoveryEscrowFactory: at(0xef),
  },
  portal: at(0xb0),
  token: MAINNET_DAI.toString() as Address,
  feeJar: at(0x6a),
}
const RECOVERY = at(0x7e)
const RECIPIENT = at(0x5e)
const NONCE = `0x${"9a".repeat(32)}` as Hex
const FEE = 10n ** 17n

const args = (token: "USDC" | "USDT"): ExecutorBridgeOutArgs => ({
  token,
  chainId: 42_161,
  recipient: RECIPIENT,
  acrossFee: 120_000n,
  conversionMinOut: 98_000_000n,
  from: AztecAddress.ZERO,
  amount: 100n * 10n ** 18n,
  proverTip: 10n ** 16n,
  relayerTip: 10n ** 18n,
  fee: FEE,
  recovery: { salt: Fr.random(), account: RECOVERY },
  nonce: NONCE,
})

describe("buildExecutorBridgeOut", () => {
  it.each([
    ["USDC", ADAPTERS.makerPsm],
    ["USDT", ADAPTERS.curve],
  ] as const)(
    "pays the fee jar, converts DAI to %s and deposits it on Across, refunding the recovery escrow",
    (token, conversion) => {
      const { operation, payload, refundTo, refundEscrow } = buildExecutorBridgeOut(
        DEPLOYMENT,
        args(token),
      )
      expect(payload.transfers).toEqual([{ amount: FEE, recipient: DEPLOYMENT.feeJar }])
      expect(payload.steps.map((step) => step.target)).toEqual([conversion, ADAPTERS.across])
      const { args: deposit } = decodeFunctionData({
        abi: AcrossAdapterAbi,
        data: payload.steps[1]!.data,
      })
      expect(deposit[0]).toMatchObject({
        destinationChainId: 42_161n,
        recipient: RECIPIENT,
        fee: 120_000n,
        depositor: refundTo,
      })
      expect(refundTo).toBe(predictRecoveryEscrow(at(0xef), payload.recoveryCommitment))
      expect(refundEscrow).toEqual({
        factory: at(0xef),
        recoveryCommitment: payload.recoveryCommitment,
      })
      expect(decodeWithdrawalMemo(operation.recoveryMemo!)).toEqual({
        executorBridge: { nonce: NONCE },
      })
      expect(() =>
        assertRouteOnExecutor(
          { executor: DEPLOYMENT.executor.address, payload },
          DEPLOYMENT.executor,
          DEPLOYMENT.feeJar,
        ),
      ).not.toThrow()
    },
  )

  it("publishes the recovery account nowhere in the release", () => {
    const { operation } = buildExecutorBridgeOut(DEPLOYMENT, args("USDC"))
    const published = operation.userPayload.toString("hex")
    expect(published).toContain(RECIPIENT.slice(2).toLowerCase())
    expect(published).not.toContain(RECOVERY.slice(2).toLowerCase())
  })

  it("refunds an address the caller names directly, and a recipient that recovers its own burn through the escrow", () => {
    const own = { ...args("USDC"), recovery: { salt: Fr.random(), account: RECIPIENT } }
    const named = buildExecutorBridgeOut(DEPLOYMENT, { ...own, refundTo: RECIPIENT })
    expect(named.refundTo).toBe(RECIPIENT)
    expect(named.refundEscrow).toBeUndefined()
    const { refundTo, payload } = buildExecutorBridgeOut(DEPLOYMENT, own)
    expect(refundTo).toBe(predictRecoveryEscrow(at(0xef), payload.recoveryCommitment))
  })

  it("refuses an executor with no factory to hide the recovery account", () => {
    const { recoveryEscrowFactory: _, ...executor } = DEPLOYMENT.executor
    expect(() => buildExecutorBridgeOut({ ...DEPLOYMENT, executor }, args("USDC"))).toThrow(
      expect.objectContaining({ code: "invariant" }),
    )
  })

  it("refuses a chain Across has no route to", () => {
    expect(() => buildExecutorBridgeOut(DEPLOYMENT, { ...args("USDC"), chainId: 9 })).toThrow(
      /no USDC route/,
    )
  })
})

describe("decodeExecutorBridgeOut", () => {
  it.each(["USDC", "USDT"] as const)("reads back the %s bridge-out a burn built", (token) => {
    const { payload, refundTo, refundEscrow } = buildExecutorBridgeOut(DEPLOYMENT, args(token))
    expect(decodeExecutorBridgeOut(payload, DEPLOYMENT.feeJar, at(0xef))).toEqual({
      token,
      chainId: 42_161,
      recipient: RECIPIENT,
      acrossFee: 120_000n,
      minReceived: 98_000_000n - 120_000n,
      refundTo,
      refundEscrow,
      fee: FEE,
    })
  })

  it.each([
    ["another factory", at(0xee)],
    ["no factory", undefined],
  ])("names the depositor alone, with no escrow to open, given %s", (_, factory) => {
    const { payload, refundTo } = buildExecutorBridgeOut(DEPLOYMENT, args("USDC"))
    const route = decodeExecutorBridgeOut(payload, DEPLOYMENT.feeJar, factory)
    expect(route).toMatchObject({ refundTo })
    expect(route).not.toHaveProperty("refundEscrow")
  })

  it.each([
    ["pays another address", at(0x99)],
    ["comes with no fee jar to check", undefined],
  ])("reads no bridge-out when its fee transfer %s", (_, feeJar) => {
    const { payload } = buildExecutorBridgeOut(DEPLOYMENT, args("USDC"))
    expect(decodeExecutorBridgeOut(payload, feeJar)).toBeUndefined()
  })
})

describe("quoteExecutorBridgeOut", () => {
  const NOW = 1_800_000_000n
  const BALANCE_SLOT = 3n
  const FEED = at(0xfe)
  const AMOUNT = 100n * 10n ** 18n
  const PROVER_TIP = 10n ** 16n

  afterEach(() => vi.unstubAllGlobals())

  /** Across's suggested fees for a route to Arbitrum, whose USDC has 6 decimals. */
  const acrossFees = () =>
    vi.stubGlobal("fetch", async () =>
      Response.json({
        totalRelayFee: { pct: "1000000000000000" },
        relayerGasFee: { pct: "0", total: "10000" },
        limits: { minDeposit: "1000000", maxDeposit: "1000000000000000" },
        outputToken: { decimals: 6 },
      }),
    )

  /** An ETH/USD feed, and an executor whose Lite PSM pays `poolPays` USDC for the DAI. */
  function fakeChain(poolPays: bigint) {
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
      const convert = decodeFunctionData({ abi: MakerPsmAdapterAbi, data: payload.steps[0]!.data })
      const minOut = convert.args[2] as bigint
      return [
        {
          calls: [
            minOut > poolPays
              ? { status: "failure", error: new Error("MakerPsmAdapter__InsufficientOutput") }
              : { status: "success", gasUsed: 400_000n },
          ],
        },
      ]
    }
    return withMulticall({
      getChainId: async () => 1,
      readContract,
      simulateBlocks,
      getBlock: async () => ({ number: 7n, baseFeePerGas: parseGwei("10"), timestamp: NOW }),
      estimateMaxPriorityFeePerGas: async () => parseGwei("1"),
    }) as unknown as PublicClient
  }

  const quote = (client: PublicClient) =>
    quoteExecutorBridgeOut(client, { feed: FEED }, DEPLOYMENT, {
      token: "USDC",
      chainId: 42_161,
      amount: AMOUNT,
      proverTip: PROVER_TIP,
      fee: FEE,
    })

  /** The conversion floor a burn of `AMOUNT` carries at the simulation's one-unit tip. */
  const floor = stableConversionMinOut({
    amount: AMOUNT,
    proverTip: PROVER_TIP,
    fee: FEE,
    relayerTip: 1n,
  })

  it("prices a route whose pool pays the burn's conversion floor", async () => {
    acrossFees()
    const { tip, minReceived } = await quote(fakeChain(floor))
    expect(tip.relayerTip).toBeGreaterThan(0n)
    expect(minReceived).toBeGreaterThan(0n)
  })

  it("refuses a route whose pool pays under the burn's conversion floor", async () => {
    acrossFees()
    await expect(quote(fakeChain(floor - 1n))).rejects.toMatchObject({ code: "move.routeUnread" })
  })
})
