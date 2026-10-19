import { describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  multicall3Abi,
  parseGwei,
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
} from "viem"
import {
  StakeEscrowFactoryAbi,
  StakeEscrowRoute,
  predictStakeEscrowAddressLocally,
  stakeEscrowArgs,
  type StakeEscrowArgs,
} from "@oxide/experiments/stake/stake_escrow.js"
import { encodeEscrowRecoverERC20 } from "@oxide/l1-contracts"
import { Fr } from "@aztec/foundation/curves/bn254"
import { L1_OPERATION_TIP_MARGIN_BPS } from "@obsidion/core/constants"
import { ETH_USD_FEED_DECIMALS, weiToUSD } from "@oxide/oxide-client/eth_usd_price_feed.js"
import {
  GAS_COST_ARGS_CALLDATA_GAS,
  WEI_PER_ETH,
  estimateL1OperationFeeValues,
  gasCostAtQuotePrice,
} from "@oxide/oxide-client/l1_operation_quote.js"
import { MULTICALL3_ADDRESS } from "../../src/services/sipaClaim.js"
import {
  StakeTipExceedsFundingError,
  buildStakeEscrowRecoverCall,
  buildStakeEscrowRunCall,
  minStakeShares,
  quoteStake,
  readStakeApy,
  readStakePosition,
} from "../../src/oxide/stakeOnWithdraw.js"
import { mappingSlot } from "../../src/oxide/swapOnWithdrawSimulator.js"

const FACTORY = "0x00000000000000000000000000000000000fac70" as Address
const VAULT = "0x000000000000000000000000000000000000ba17" as Address
const EXECUTOR = "0x0000000000000000000000000000000000e0e0e0" as Address
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f" as Address
const SUBSIDY = "0x0000000000000000000000000000000000005b51" as Address
const FEED = "0x000000000000000000000000000000000000feed" as Address
const SENDER = "0x0000000000000000000000000000000000000b0b" as Address
const RECEIVER = "0x0000000000000000000000000000000000057a4e" as Address
const DAI_BALANCE_SLOT = 2n
const NOW = 1_800_000_000n
const BASE_FEE = parseGwei("10")
const PRIORITY_FEE = parseGwei("1")
const FEES = await estimateL1OperationFeeValues({
  getBlock: async () => ({ baseFeePerGas: BASE_FEE }),
  estimateMaxPriorityFeePerGas: async () => PRIORITY_FEE,
} as unknown as PublicClient)
const GAS_USED = 420_000n
const ETH_USD = 3000n * 10n ** ETH_USD_FEED_DECIMALS
const SHARES_MINTED = 49_000n * 10n ** 18n
const deployment = {
  stakeEscrowFactory: FACTORY,
  stakeVault: VAULT,
  operationExecutor: EXECUTOR,
  dai: DAI,
  withdrawalSubsidy: SUBSIDY,
}

const word = (value: bigint) => encodeAbiParameters([{ type: "uint256" }], [value])

function fakeClient() {
  return {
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
        switch (functionName) {
          case "PRICE_FEED":
            return FEED
          case "latestRoundData":
            return [0n, ETH_USD, 0n, NOW, 0n]
          case "convertToAssets":
            return ((args![0] as bigint) * 102n) / 100n
          case "balanceOf": {
            const wanted = mappingSlot(args![0] as Address, DAI_BALANCE_SLOT)
            const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
            return hit ? BigInt(hit.value) : 7n * 10n ** 18n
          }
          default:
            throw new Error(`unexpected read ${functionName}`)
        }
      },
    ),
    getBlock: vi.fn(async () => ({ number: 7n, baseFeePerGas: BASE_FEE, timestamp: NOW })),
    estimateMaxPriorityFeePerGas: vi.fn(async () => PRIORITY_FEE),
    simulateBlocks: vi.fn(async (_request: unknown) => [
      { calls: [{ status: "success", result: 0n, gasUsed: GAS_USED, data: "0x", logs: [] }] },
    ]),
    call: vi.fn(async (_request: { to: Address; data: Hex; stateOverride?: StateOverride }) => ({
      data: encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: [
          { success: true, returnData: word(10n) },
          { success: true, returnData: "0x" },
          { success: true, returnData: word(10n + SHARES_MINTED) },
        ],
      }),
    })),
  }
}

const quote = (client: ReturnType<typeof fakeClient>, escrowFunding: bigint) =>
  quoteStake(client as unknown as PublicClient, deployment, {
    escrowFunding,
    receiver: RECEIVER,
    sender: SENDER,
  })

describe("quoteStake", () => {
  it("prices the relayer's run and measures the shares it mints to the receiver", async () => {
    const client = fakeClient()
    const funding = 1_000n * 10n ** 18n

    const result = await quote(client, funding)

    const minPayout = gasCostAtQuotePrice(
      GAS_USED + GAS_COST_ARGS_CALLDATA_GAS,
      { number: 7n, baseFeePerGas: BASE_FEE },
      FEES,
      weiToUSD(WEI_PER_ETH, ETH_USD),
    )
    expect(result.minPayout).toBe(minPayout)
    expect(result.relayerTip).toBe((minPayout * L1_OPERATION_TIP_MARGIN_BPS + 9_999n) / 10_000n)
    expect(result.shares).toBe(SHARES_MINTED)
    expect(result.assets).toBe((SHARES_MINTED * 102n) / 100n)

    const { blocks } = client.simulateBlocks.mock.calls[0]![0] as {
      blocks: { calls: { to: Address; functionName: string; args: readonly unknown[] }[] }[]
    }
    const [target, runCalldata] = blocks[0]!.calls[0]!.args as [Address, Hex]
    expect(target.toLowerCase()).toBe(FACTORY)
    const run = decodeFunctionData({ abi: StakeEscrowFactoryAbi, data: runCalldata })
    const simulated = run.args[0] as StakeEscrowArgs
    expect(simulated.route).toBe(StakeEscrowRoute.STAKE)
    expect(simulated.receiver.toLowerCase()).toBe(RECEIVER)

    // The share measurement runs the escrow with the quoted tip, funded at the same address it predicts.
    const measured = client.call.mock.calls[0]![0]
    expect(measured.to).toBe(MULTICALL3_ADDRESS)
    const calls = decodeFunctionData({ abi: multicall3Abi, data: measured.data })
      .args[0] as readonly {
      target: Address
      callData: Hex
    }[]
    const finalArgs = decodeFunctionData({ abi: StakeEscrowFactoryAbi, data: calls[1]!.callData })
      .args[0] as StakeEscrowArgs
    expect(finalArgs.relayerTip).toBe(result.relayerTip)
    expect(measured.stateOverride?.[0]?.stateDiff).toEqual([
      {
        slot: mappingSlot(predictStakeEscrowAddressLocally(FACTORY, finalArgs), DAI_BALANCE_SLOT),
        value: `0x${funding.toString(16).padStart(64, "0")}`,
      },
    ])
  })

  it("refuses a stake whose escrow could not pay the tip", async () => {
    await expect(quote(fakeClient(), 1n)).rejects.toBeInstanceOf(StakeTipExceedsFundingError)
  })
})

describe("minStakeShares", () => {
  it("takes the slippage off the quoted shares", () => {
    expect(minStakeShares(10_000n, 150n)).toBe(9_850n)
    expect(() => minStakeShares(1n, 10_000n)).toThrow(RangeError)
  })
})

describe("stake escrow exits", () => {
  const args = stakeEscrowArgs({
    receiver: RECEIVER,
    minShares: 1n,
    recoveryCommitment: `0x${"0".repeat(63)}1`,
    relayerTip: 3n,
    nonce: `0x${"0".repeat(62)}42`,
  })
  const escrow = predictStakeEscrowAddressLocally(FACTORY, args)
  const recovery = { account: SENDER, salt: new Fr(9n) }
  const params = {
    factory: FACTORY,
    escrow,
    args,
    recovery,
    signature: "0x1234" as Hex,
    target: SENDER,
    token: DAI,
    nonce: `0x${"0".repeat(63)}7` as Hex,
    deadline: 99n,
  }
  const recoverData = encodeEscrowRecoverERC20({
    recoverySalt: recovery.salt.toString() as Hex,
    account: SENDER,
    signature: params.signature,
    target: SENDER,
    token: DAI,
    nonce: params.nonce,
    deadline: 99n,
  })

  it("runs the escrow through the factory", () => {
    const call = buildStakeEscrowRunCall(FACTORY, args)
    expect(call.to).toBe(FACTORY)
    expect(decodeFunctionData({ abi: StakeEscrowFactoryAbi, data: call.data }).functionName).toBe(
      "deployAndExecute",
    )
  })

  it("recovers from a deployed escrow directly, and deploys one that never ran in the same call", () => {
    expect(buildStakeEscrowRecoverCall({ ...params, deployed: true })).toEqual({
      to: escrow,
      data: recoverData,
    })
    const batched = buildStakeEscrowRecoverCall({ ...params, deployed: false })
    expect(batched.to).toBe(MULTICALL3_ADDRESS)
    const calls = decodeFunctionData({ abi: multicall3Abi, data: batched.data })
      .args[0] as readonly {
      target: Address
      callData: Hex
    }[]
    expect(calls.map((c) => c.target.toLowerCase())).toEqual([FACTORY, escrow.toLowerCase()])
    expect(
      decodeFunctionData({ abi: StakeEscrowFactoryAbi, data: calls[0]!.callData }).functionName,
    ).toBe("deploy")
    expect(calls[1]!.callData).toBe(recoverData)
  })
})

describe("readStakePosition", () => {
  it("values held and queued shares together", async () => {
    const position = await readStakePosition(fakeClient() as unknown as PublicClient, {
      stakeVault: VAULT,
      account: RECEIVER,
      queued: 3n * 10n ** 18n,
    })
    expect(position).toEqual({
      shares: 7n * 10n ** 18n,
      queuedShares: 3n * 10n ** 18n,
      assets: (10n * 10n ** 18n * 102n) / 100n,
    })
  })
})

describe("readStakeApy", () => {
  const DAY = 24n * 60n * 60n
  const LATEST = 1_000_000n
  // The share price at each block; a block missing from the map is one the RPC cannot read.
  const apyClient = (prices: Map<bigint, bigint>, latest = LATEST) => ({
    getBlock: vi.fn(async (args: { blockTag?: string; blockNumber?: bigint }) => {
      const number = args.blockNumber ?? latest
      return { number, timestamp: NOW - (latest - number) * 12n }
    }),
    readContract: vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => {
      const price = prices.get(blockNumber)
      if (price === undefined) throw new Error("missing trie node")
      return price
    }),
  })
  const weekBack = LATEST - (7n * DAY) / 12n
  const dayBack = LATEST - DAY / 12n

  it("annualizes the share price's growth over the last week", async () => {
    const prices = new Map([
      [LATEST, 1_001_000_000_000_000_000n],
      [weekBack, 10n ** 18n],
    ])
    const result = await readStakeApy(apyClient(prices) as unknown as PublicClient, VAULT)
    expect(result?.windowSeconds).toBe(7 * 24 * 60 * 60)
    expect(result!.apy).toBeCloseTo(1.001 ** (365 / 7) - 1, 9)
  })

  it("reads 0% while the share price has not moved", async () => {
    const prices = new Map([
      [LATEST, 10n ** 18n],
      [weekBack, 10n ** 18n],
    ])
    expect((await readStakeApy(apyClient(prices) as unknown as PublicClient, VAULT))?.apy).toBe(0)
  })

  it("is negative after a loss", async () => {
    const prices = new Map([
      [LATEST, 99n * 10n ** 16n],
      [weekBack, 10n ** 18n],
    ])
    expect(
      (await readStakeApy(apyClient(prices) as unknown as PublicClient, VAULT))!.apy,
    ).toBeLessThan(0)
  })

  it("falls back to a day for a vault younger than a week", async () => {
    const prices = new Map([
      [LATEST, 1_000_100_000_000_000_000n],
      [dayBack, 10n ** 18n],
    ])
    const result = await readStakeApy(apyClient(prices) as unknown as PublicClient, VAULT)
    expect(result?.windowSeconds).toBe(24 * 60 * 60)
  })

  it("is undefined without a day of history", async () => {
    const prices = new Map([[LATEST, 10n ** 18n]])
    expect(await readStakeApy(apyClient(prices) as unknown as PublicClient, VAULT)).toBeUndefined()
  })
})
