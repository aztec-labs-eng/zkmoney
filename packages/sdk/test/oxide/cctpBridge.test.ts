import { describe, expect, it, vi } from "vitest"
import {
  decodeFunctionData,
  getAddress,
  multicall3Abi,
  parseGwei,
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
} from "viem"
import { CCTPBridgeEscrowFactoryAbi } from "@oxide/l1-contracts"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { ETH_USD_FEED_DECIMALS } from "@oxide/oxide-client/eth_usd_price_feed.js"
import { MULTICALL3_ADDRESS } from "../../src/services/sipaClaim.js"
import {
  CCTP_HYPEREVM_DOMAIN,
  CctpBridgeRoute,
  CctpFinality,
  CctpTipExceedsFundingError,
  buildCctpEscrowRecoverCall,
  buildCctpEscrowRunCall,
  predictCctpBridgeEscrowAddressLocally,
  quoteCctpEscrowTip,
  type CctpBridgeEscrowArgs,
} from "../../src/oxide/cctpBridge.js"
import { mappingSlot } from "../../src/oxide/swapOnWithdrawSimulator.js"

const FACTORY = "0x00000000000000000000000000000000000fac77" as Address
const EXECUTOR = "0x0000000000000000000000000000000000e0e0e0" as Address
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f" as Address
const SUBSIDY = "0x0000000000000000000000000000000000005b51" as Address
const FEED = "0x000000000000000000000000000000000000feed" as Address
const SENDER = "0x0000000000000000000000000000000000000b0b" as Address
const RECIPIENT = getAddress(`0x${"4c".repeat(20)}`)
const DAI_BALANCE_SLOT = 2n
const NOW = 1_800_000_000n
const GAS_USED = 260_000n
const ETH_USD = 3000n * 10n ** ETH_USD_FEED_DECIMALS

const deployment = {
  cctpBridgeEscrowFactory: FACTORY,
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
    getBlock: vi.fn(async () => ({ number: 7n, baseFeePerGas: parseGwei("10"), timestamp: NOW })),
    estimateMaxPriorityFeePerGas: vi.fn(async () => parseGwei("1")),
    simulateBlocks: vi.fn(async ({ blocks }: { blocks: { calls: { args: unknown[] }[] }[] }) => [
      {
        calls: [
          blocks[0]!.calls[0]!.args.length === 6
            ? { status: "success", result: 0n, gasUsed: GAS_USED, data: "0x", logs: [] }
            : { status: "failure", error: new Error("no data"), gasUsed: 0n },
        ],
      },
    ]),
  }
}

const quote = (client: ReturnType<typeof fakeClient>, escrowFunding: bigint) =>
  quoteCctpEscrowTip(client as unknown as PublicClient, deployment, {
    route: CctpBridgeRoute.HyperCoreSpot,
    destinationDomain: CCTP_HYPEREVM_DOMAIN,
    recipient: RECIPIENT,
    minFinalityThreshold: CctpFinality.Fast,
    escrowFunding,
    sender: SENDER,
  })

describe("quoteCctpEscrowTip", () => {
  it("simulates the relayer's run of the HyperCore escrow funded with what the release leaves it", async () => {
    const client = fakeClient()
    const funding = 100n * 10n ** 18n

    const tip = await quote(client, funding)

    expect(tip.gasUsed).toBe(GAS_USED)
    expect(tip.relayerTip).toBeGreaterThan(tip.minPayout)
    const request = client.simulateBlocks.mock.calls
      .map(([entry]) => entry)
      .find((entry) => entry.blocks[0]!.calls[0]!.args.length === 6) as unknown as {
      blocks: {
        stateOverrides: StateOverride
        calls: { to: Address; args: readonly unknown[] }[]
      }[]
    }
    const call = request.blocks[0]!.calls[0]!
    expect(call.to).toBe(EXECUTOR)
    const [target, runCalldata] = call.args as [Address, Hex]
    expect(target.toLowerCase()).toBe(FACTORY)
    const run = decodeFunctionData({ abi: CCTPBridgeEscrowFactoryAbi, data: runCalldata })
    expect(run.functionName).toBe("deployAndExecute")
    const args = run.args[0] as CctpBridgeEscrowArgs
    expect(args.route).toBe(CctpBridgeRoute.HyperCoreSpot)
    expect(args.destinationDomain).toBe(CCTP_HYPEREVM_DOMAIN)
    expect(args.recipient).toBe(RECIPIENT)
    const daiOverride = request.blocks[0]!.stateOverrides.find(
      (entry) => entry.address.toLowerCase() === DAI,
    )
    expect(daiOverride?.stateDiff).toEqual([
      {
        slot: mappingSlot(predictCctpBridgeEscrowAddressLocally(FACTORY, args), DAI_BALANCE_SLOT),
        value: `0x${funding.toString(16).padStart(64, "0")}`,
      },
    ])
  })

  it("refuses a funding the tip would eat", async () => {
    await expect(quote(fakeClient(), 1n)).rejects.toBeInstanceOf(CctpTipExceedsFundingError)
  })
})

describe("CCTP escrow calls", () => {
  const args: CctpBridgeEscrowArgs = {
    route: CctpBridgeRoute.HyperCoreSpot,
    destinationDomain: CCTP_HYPEREVM_DOMAIN,
    recipient: RECIPIENT,
    minFinalityThreshold: CctpFinality.Fast,
    maxFee: 1_200_000n,
    recoveryCommitment: `0x${"3d".repeat(32)}`,
    relayerTip: 5n,
    nonce: `0x${"99".repeat(32)}`,
  }
  const escrow = predictCctpBridgeEscrowAddressLocally(FACTORY, args)

  it("runs the escrow through the factory's deployAndExecute", () => {
    const call = buildCctpEscrowRunCall(FACTORY, args)
    expect(call.to).toBe(FACTORY)
    const decoded = decodeFunctionData({ abi: CCTPBridgeEscrowFactoryAbi, data: call.data })
    expect(decoded.functionName).toBe("deployAndExecute")
  })

  it("deploys an escrow that never ran before recovering it, all in one Multicall3", () => {
    const recover = (deployed: boolean) =>
      buildCctpEscrowRecoverCall({
        deployed,
        factory: FACTORY,
        escrow,
        args,
        recovery: { account: SENDER, salt: new Fr(7n) },
        signature: "0x1234",
        target: SENDER,
        token: DAI,
        nonce: `0x${"01".repeat(32)}`,
        deadline: 1n,
      })

    expect(recover(true).to).toBe(escrow)
    const undeployed = recover(false)
    expect(undeployed.to).toBe(MULTICALL3_ADDRESS)
    const { args: aggregated } = decodeFunctionData({ abi: multicall3Abi, data: undeployed.data })
    const calls = aggregated![0] as readonly { target: Address; callData: Hex }[]
    expect(calls.map((call) => call.target.toLowerCase())).toEqual([FACTORY, escrow.toLowerCase()])
    expect(
      decodeFunctionData({ abi: CCTPBridgeEscrowFactoryAbi, data: calls[0]!.callData })
        .functionName,
    ).toBe("deploy")
  })
})
