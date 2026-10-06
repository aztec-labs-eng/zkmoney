/**
 * Moves into and out of Sky savings run through a `SkyEscrow`, which pays whoever runs it a DAI tip. The
 * tip is priced the way the swap escrow's is: the relayer's exact `OperationExecutor.execute`, estimated
 * against the counterfactual escrow funded by state override, at the gas price the relayer pays.
 */
import {
  OperationExecutorAbi,
  SkyEscrowFactoryAbi,
  SkyRoute,
  WithdrawalSubsidyAbi,
  encodeEscrowRecoverERC20,
  encodeSkyEscrowDeploy,
  predictSkyEscrowAddressLocally,
  type SkyEscrowArgs,
} from "@oxide/l1-contracts"
import { AGGREGATOR_V3_READ_ABI } from "@oxide/oxide-client/eth_usd_price_feed.js"
import { MAX_PRIORITY_FEE_WEI } from "@oxide/oxide-lib/oxide_constants.gen.js"
import {
  decodeFunctionResult,
  encodeFunctionData,
  keccak256,
  multicall3Abi,
  numberToHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { MULTICALL3_ADDRESS } from "../services/sipaClaim.js"
import type { SwapEscrowCall, SwapRecovery } from "./swapOnWithdraw.js"
import {
  findBalanceOfSlot,
  mappingSlot,
  relayerTipFromGas,
  type RelayerTipEstimate,
} from "./swapOnWithdrawSimulator.js"

/** The run opens neither commitment; both only need to be nonzero and field-sized. */
const SIMULATION_COMMITMENT = `0x00${keccak256(
  new TextEncoder().encode("obsidion.sky-savings.simulation"),
).slice(4)}` as const
const SIMULATION_NONCE = keccak256(
  new TextEncoder().encode("obsidion.sky-savings.simulation-nonce"),
)

export interface SkyEscrowDeployment {
  skyEscrowFactory: Address
  operationExecutor: Address
  /** What the escrow holds and pays its tip in: DAI on both routes. */
  dai: Address
  /** A withdrawal subsidy on the same chain; its `PRICE_FEED` prices the relayer's gas. */
  withdrawalSubsidy: Address
}

/** The escrow would hold too little to pay the tip that runs it. */
export class SkyTipExceedsFundingError extends RangeError {
  constructor(readonly tip: RelayerTipEstimate, readonly escrowFunding: bigint) {
    super(
      `sky savings: the relayer tip ${tip.relayerTip} leaves nothing of the ${escrowFunding} escrowed`,
    )
  }
}

export async function quoteSkyEscrowTip(
  client: Pick<PublicClient, "estimateGas" | "getBlock" | "readContract">,
  deployment: SkyEscrowDeployment,
  args: {
    route: SkyRoute
    /** DAI the release leaves at the escrow. */
    escrowFunding: bigint
    /** Whoever sends the run in the simulation; any address. */
    sender: Address
    /** The last quoted tip. Gas is estimated with it committed, so the estimate converges on the real send. */
    previousTip?: bigint
  },
): Promise<RelayerTipEstimate> {
  const seedTip =
    args.previousTip !== undefined && args.previousTip < args.escrowFunding ? args.previousTip : 0n
  const escrowArgs: SkyEscrowArgs = {
    route: args.route,
    recipientCommitment: SIMULATION_COMMITMENT,
    recoveryCommitment: SIMULATION_COMMITMENT,
    relayerTip: seedTip,
    nonce: SIMULATION_NONCE,
  }
  const escrow = predictSkyEscrowAddressLocally(deployment.skyEscrowFactory, escrowArgs)
  const [balanceOfSlot, block, feed] = await Promise.all([
    findBalanceOfSlot(client, deployment.dai),
    client.getBlock({ blockTag: "latest" }),
    client.readContract({
      address: deployment.withdrawalSubsidy,
      abi: WithdrawalSubsidyAbi,
      functionName: "PRICE_FEED",
    }),
  ])
  const [, answer, , updatedAt] = await client.readContract({
    address: feed,
    abi: AGGREGATOR_V3_READ_ABI,
    functionName: "latestRoundData",
  })
  const gasEstimate = await client.estimateGas({
    account: args.sender,
    to: deployment.operationExecutor,
    data: encodeFunctionData({
      abi: OperationExecutorAbi,
      functionName: "execute",
      args: [deployment.skyEscrowFactory, encodeSkyEscrowDeploy(escrowArgs), deployment.dai, 0n],
    }),
    stateOverride: [
      {
        address: deployment.dai,
        stateDiff: [
          {
            slot: mappingSlot(escrow, balanceOfSlot),
            value: numberToHex(args.escrowFunding, { size: 32 }),
          },
        ],
      },
    ],
  })
  const tip = relayerTipFromGas({
    gasEstimate,
    baseFee: block.baseFeePerGas ?? 0n,
    ethUsd: { answer, updatedAt },
    blockTimestamp: block.timestamp,
  })
  if (args.escrowFunding <= tip.relayerTip)
    throw new SkyTipExceedsFundingError(tip, args.escrowFunding)
  return tip
}

/**
 * Gas a move's release uses through the relayer's `OperationExecutor`. A stake's is a plain DAI release, as measured
 * on the sandbox. An unstake's adds the Sky executor's redeem and conversion, measured on mainnet by oxide's
 * `SkySavings.fork.t.sol` as the difference between its two releases.
 */
export const SKY_RELEASE_GAS: Record<SkyRoute, bigint> = {
  [SkyRoute.Stake]: 215_000n,
  [SkyRoute.Unstake]: 335_000n,
}

/** `IExecutor.Flow.Withdrawal`. */
const WITHDRAWAL_FLOW = 0

/**
 * The DAI tip a move's release offers: the relayer's floor for the release less the withdrawal subsidy it collects,
 * and nothing once the subsidy covers it. The relayer runs each L1 operation only when that operation pays for
 * itself, so the escrow tip cannot pay for the release.
 */
export async function quoteSkyReleaseTip(
  client: Pick<PublicClient, "call" | "getBlock" | "readContract">,
  /** The source deployment's withdrawal subsidy, which the release claims. */
  withdrawalSubsidy: Address,
  route: SkyRoute,
): Promise<RelayerTipEstimate & { subsidy: bigint }> {
  const [block, feed] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    client.readContract({
      address: withdrawalSubsidy,
      abi: WithdrawalSubsidyAbi,
      functionName: "PRICE_FEED",
    }),
  ])
  const baseFee = block.baseFeePerGas ?? 0n
  const [[, answer, , updatedAt], quoted] = await Promise.all([
    client.readContract({
      address: feed,
      abi: AGGREGATOR_V3_READ_ABI,
      functionName: "latestRoundData",
    }),
    // The subsidy pays at the release's gas price: the base fee plus the relayer's priority fee.
    client.call({
      to: withdrawalSubsidy,
      data: encodeFunctionData({
        abi: WithdrawalSubsidyAbi,
        functionName: "quoteSubsidy",
        args: [WITHDRAWAL_FLOW],
      }),
      gasPrice: baseFee + MAX_PRIORITY_FEE_WEI,
    }),
  ])
  const subsidy = quoted.data
    ? decodeFunctionResult({
        abi: WithdrawalSubsidyAbi,
        functionName: "quoteSubsidy",
        data: quoted.data,
      })
    : 0n
  const floor = relayerTipFromGas({
    gasEstimate: SKY_RELEASE_GAS[route],
    baseFee,
    ethUsd: { answer, updatedAt },
    blockTimestamp: block.timestamp,
  })
  // The margin covers the whole release: the subsidy is capped and can drain, so it need not rise with gas.
  const relayerTip = floor.relayerTip > subsidy ? floor.relayerTip - subsidy : 0n
  return { ...floor, relayerTip, subsidy }
}

/** Run a Sky escrow nobody relayed: `deployAndExecute(args)`, which pays the sender its tip. Any EOA can send it. */
export function buildSkyEscrowRunCall(factory: Address, args: SkyEscrowArgs): SwapEscrowCall {
  return { to: factory, data: encodeSkyEscrowDeploy(args) }
}

/**
 * `recoverERC20` on a Sky escrow, signed by its recovery account. An escrow that never ran has no code,
 * so the factory's deploy-only `deploy` and the recovery then ride one Multicall3 `aggregate3`, as the
 * swap escrow's recovery does. Any EOA can send it.
 */
export function buildSkyEscrowRecoverCall(params: {
  deployed: boolean
  factory: Address
  escrow: Address
  args: SkyEscrowArgs
  recovery: SwapRecovery
  signature: Hex
  target: Address
  token: Address
  nonce: Hex
  /** Unix seconds after which the escrow refuses the signature. */
  deadline: bigint
}): SwapEscrowCall {
  const recoverData = encodeEscrowRecoverERC20({
    recoverySalt: params.recovery.salt.toString() as Hex,
    account: params.recovery.account,
    signature: params.signature,
    target: params.target,
    token: params.token,
    nonce: params.nonce,
    deadline: params.deadline,
  })
  if (params.deployed) return { to: params.escrow, data: recoverData }
  const deploy = encodeFunctionData({
    abi: SkyEscrowFactoryAbi,
    functionName: "deploy",
    args: [params.args],
  })
  const calls = [
    { target: params.factory, allowFailure: false, callData: deploy },
    { target: params.escrow, allowFailure: false, callData: recoverData },
  ]
  return {
    to: MULTICALL3_ADDRESS,
    data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }),
  }
}
