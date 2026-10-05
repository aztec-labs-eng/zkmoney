import { describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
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
  predictSkyEscrowAddressLocally,
} from "@oxide/l1-contracts"
import { ETH_USD_FEED_DECIMALS } from "@oxide/oxide-client/eth_usd_price_feed.js"
import { SkyTipExceedsFundingError, quoteSkyEscrowTip } from "../../src/oxide/skySavings.js"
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
    estimateGas: vi.fn(async () => GAS_ESTIMATE),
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
