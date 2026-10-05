import { describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  parseGwei,
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
} from "viem"
import {
  OperationExecutorAbi,
  SkyEscrowFactoryAbi,
  SkyRoute,
  WithdrawalSubsidyAbi,
  encodeEscrowRecoverERC20,
  encodeSkyEscrowDeploy,
  predictSkyEscrowAddressLocally,
} from "@oxide/l1-contracts"
import { Fr } from "@aztec/foundation/curves/bn254"
import { multicall3Abi } from "viem"
import { MULTICALL3_ADDRESS } from "../../src/services/sipaClaim.js"
import { ETH_USD_FEED_DECIMALS } from "@oxide/oxide-client/eth_usd_price_feed.js"
import { MAX_PRIORITY_FEE_WEI } from "@oxide/oxide-lib/oxide_constants.gen.js"
import {
  SKY_RELEASE_GAS,
  SkyTipExceedsFundingError,
  buildSkyEscrowRecoverCall,
  buildSkyEscrowRunCall,
  quoteSkyEscrowTip,
  quoteSkyReleaseTip,
} from "../../src/oxide/skySavings.js"
import { mappingSlot, relayerTipFromGas } from "../../src/oxide/swapOnWithdrawSimulator.js"

const FACTORY = "0x00000000000000000000000000000000000fac70" as Address
const EXECUTOR = "0x0000000000000000000000000000000000e0e0e0" as Address
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f" as Address
const SUBSIDY = "0x0000000000000000000000000000000000005b51" as Address
const FEED = "0x000000000000000000000000000000000000feed" as Address
const SENDER = "0x0000000000000000000000000000000000000b0b" as Address
const DAI_BALANCE_SLOT = 2n
const NOW = 1_800_000_000n
const BASE_FEE = parseGwei("10")
const GAS_ESTIMATE = 300_000n
const ETH_USD = 3000n * 10n ** ETH_USD_FEED_DECIMALS
const deployment = {
  skyEscrowFactory: FACTORY,
  operationExecutor: EXECUTOR,
  dai: DAI,
  withdrawalSubsidy: SUBSIDY,
}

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
          case "balanceOf": {
            const wanted = mappingSlot(args![0] as Address, DAI_BALANCE_SLOT)
            const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
            return hit ? BigInt(hit.value) : 0n
          }
          default:
            throw new Error(`unexpected read ${functionName}`)
        }
      },
    ),
    getBlock: vi.fn(async () => ({ baseFeePerGas: BASE_FEE, timestamp: NOW })),
    estimateGas: vi.fn(async (_request: unknown) => GAS_ESTIMATE),
  }
}

const quote = (client: ReturnType<typeof fakeClient>, escrowFunding: bigint) =>
  quoteSkyEscrowTip(client as unknown as PublicClient, deployment, {
    route: SkyRoute.Stake,
    escrowFunding,
    sender: SENDER,
  })

describe("quoteSkyEscrowTip", () => {
  it("prices the relayer's run of an escrow funded with what the release leaves it", async () => {
    const client = fakeClient()
    const funding = 50n * 10n ** 18n

    const tip = await quote(client, funding)

    expect(tip).toEqual(
      relayerTipFromGas({
        gasEstimate: GAS_ESTIMATE,
        baseFee: BASE_FEE,
        ethUsd: { answer: ETH_USD, updatedAt: NOW },
        blockTimestamp: NOW,
      }),
    )
    const estimate = client.estimateGas.mock.calls[0]![0] as {
      to: Address
      data: Hex
      stateOverride: StateOverride
    }
    expect(estimate.to).toBe(EXECUTOR)
    const execute = decodeFunctionData({ abi: OperationExecutorAbi, data: estimate.data })
    const [target, runCalldata, payoutToken] = execute.args as [Address, Hex, Address, bigint]
    expect([target.toLowerCase(), payoutToken.toLowerCase()]).toEqual([FACTORY, DAI])
    const run = decodeFunctionData({ abi: SkyEscrowFactoryAbi, data: runCalldata })
    expect(run.functionName).toBe("deployAndExecute")
    const args = run.args[0] as Parameters<typeof predictSkyEscrowAddressLocally>[1]
    expect(args.route).toBe(SkyRoute.Stake)
    expect(estimate.stateOverride[0]!.stateDiff).toEqual([
      {
        slot: mappingSlot(predictSkyEscrowAddressLocally(FACTORY, args), DAI_BALANCE_SLOT),
        value: `0x${funding.toString(16).padStart(64, "0")}`,
      },
    ])
  })

  it("refuses a move whose escrow could not pay the tip", async () => {
    await expect(quote(fakeClient(), 1n)).rejects.toBeInstanceOf(SkyTipExceedsFundingError)
  })
})

describe("quoteSkyReleaseTip", () => {
  const subsidized = (subsidy: bigint) => ({
    ...fakeClient(),
    call: vi.fn(async () => ({
      data: encodeFunctionResult({
        abi: WithdrawalSubsidyAbi,
        functionName: "quoteSubsidy",
        result: subsidy,
      }),
    })),
  })
  const floor = (route: SkyRoute) =>
    relayerTipFromGas({
      gasEstimate: SKY_RELEASE_GAS[route],
      baseFee: BASE_FEE,
      ethUsd: { answer: ETH_USD, updatedAt: NOW },
      blockTimestamp: NOW,
    }).relayerTip
  const releaseTip = (client: ReturnType<typeof subsidized>, route: SkyRoute) =>
    quoteSkyReleaseTip(client as unknown as PublicClient, SUBSIDY, route)

  it("offers what the relayer's floor asks beyond the subsidy, priced at the release's gas price", async () => {
    const client = subsidized(10n ** 15n)

    const tip = await releaseTip(client, SkyRoute.Unstake)

    expect(tip.relayerTip).toBe(floor(SkyRoute.Unstake) - 10n ** 15n)
    expect(client.call).toHaveBeenCalledWith({
      to: SUBSIDY,
      data: encodeFunctionData({
        abi: WithdrawalSubsidyAbi,
        functionName: "quoteSubsidy",
        args: [0],
      }),
      gasPrice: BASE_FEE + MAX_PRIORITY_FEE_WEI,
    })
  })

  it("prices the Sky executor's release above a plain one", async () => {
    const [stake, unstake] = await Promise.all([
      releaseTip(subsidized(0n), SkyRoute.Stake),
      releaseTip(subsidized(0n), SkyRoute.Unstake),
    ])
    expect(unstake.relayerTip).toBeGreaterThan(stake.relayerTip)
  })

  it("offers nothing once the subsidy covers the release", async () => {
    const tip = await releaseTip(subsidized(floor(SkyRoute.Stake)), SkyRoute.Stake)
    expect(tip.relayerTip).toBe(0n)
  })
})

describe("Sky escrow exits", () => {
  const args = {
    route: SkyRoute.Unstake,
    recipientCommitment: `0x${"ab".repeat(32)}` as Hex,
    recoveryCommitment: `0x00${"cd".repeat(31)}` as Hex,
    relayerTip: 7n,
    nonce: `0x${"ef".repeat(32)}` as Hex,
  }
  const ESCROW = predictSkyEscrowAddressLocally(FACTORY, args)
  const recover = {
    escrow: ESCROW,
    factory: FACTORY,
    args,
    recovery: { account: SENDER, salt: new Fr(42n) },
    signature: "0x1234" as Hex,
    target: SENDER,
    token: DAI,
    nonce: `0x${"01".repeat(32)}` as Hex,
    deadline: 99n,
  }
  const recoverData = encodeEscrowRecoverERC20({
    recoverySalt: recover.recovery.salt.toString() as Hex,
    account: SENDER,
    signature: recover.signature,
    target: SENDER,
    token: DAI,
    nonce: recover.nonce,
    deadline: 99n,
  })

  it("runs the escrow through the factory", () => {
    expect(buildSkyEscrowRunCall(FACTORY, args)).toEqual({
      to: FACTORY,
      data: encodeSkyEscrowDeploy(args),
    })
  })

  it("recovers from a deployed escrow directly, and deploys one that never ran in the same call", () => {
    expect(buildSkyEscrowRecoverCall({ ...recover, deployed: true })).toEqual({
      to: ESCROW,
      data: recoverData,
    })
    const undeployed = buildSkyEscrowRecoverCall({ ...recover, deployed: false })
    expect(undeployed.to).toBe(MULTICALL3_ADDRESS)
    const [calls] = decodeFunctionData({ abi: multicall3Abi, data: undeployed.data })
      .args as readonly [readonly { target: Address; callData: Hex }[]]
    const deploy = decodeFunctionData({ abi: SkyEscrowFactoryAbi, data: calls[0]!.callData })
    expect([deploy.functionName, deploy.args[0]]).toEqual(["deploy", args])
    expect(calls[1]).toMatchObject({ target: ESCROW, callData: recoverData })
  })
})
