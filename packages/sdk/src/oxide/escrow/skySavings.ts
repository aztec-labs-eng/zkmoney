/**
 * Moves into and out of Sky savings run through a `SkyEscrow`, which pays whoever runs it a DAI tip. The
 * tip is priced the way the swap escrow's is, by oxide's relayer quote: the relayer's exact
 * `OperationExecutor.execute`, simulated against the counterfactual escrow funded by state override.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  SkyEscrowAbi,
  SkyEscrowFactoryAbi,
  SkyRoute,
  encodeSkyEscrowDeploy,
  predictSkyEscrowAddressLocally,
  type SkyEscrowArgs,
} from "@oxide/experiments/sky/sky_savings.js"
import { buildSkyEscrowWithdrawal } from "@oxide/experiments/sky/withdraw_escrow.js"
import { PlainWithdrawalSubsidyAbi, encodeEscrowRecoverERC20 } from "@oxide/l1-contracts"
import type { L1OperationBroadcaster } from "@oxide/oxide-client/broadcaster_calls.js"
import { checkedEscrowFunding } from "@oxide/oxide-client/withdraw_escrows/escrow_withdrawal.js"
import {
  UINT256_EXTRA_CALLDATA_GAS,
  estimateL1OperationFeeValues,
} from "@oxide/oxide-client/l1_operation_quote.js"
import {
  decodeFunctionResult,
  encodeFunctionData,
  keccak256,
  multicall3Abi,
  numberToHex,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
} from "viem"
import { MULTICALL3_ADDRESS } from "../../services/sipa/sipaClaim.js"
import type { WithdrawalOptions } from "../../services/withdrawal/plainWithdrawal.js"
import { quoteL1OperationTip, type RelayerTipEstimate } from "../tip/l1OperationQuote.js"
import type { SwapEscrowCall, SwapRecovery } from "./swapOnWithdraw.js"
import { findBalanceOfSlot, mappingSlot } from "./swapOnWithdrawSimulator.js"
import {
  PAR_TIP_TOKEN,
  netOfSubsidy,
  readTipPrices,
  tipQuote,
  withTipMargin,
  type TipTokenPrice,
} from "../tip/tipQuote.js"

/** The run opens neither commitment; both only need to be nonzero and field-sized. */
const SIMULATION_COMMITMENT = `0x00${keccak256(
  new TextEncoder().encode("obsidion.sky-savings.simulation"),
).slice(4)}` as const
const SIMULATION_NONCE = keccak256(
  new TextEncoder().encode("obsidion.sky-savings.simulation-nonce"),
)
/** Every Sky savings tip is paid in DAI, a move out's after the redeem, so sUSDS's vault rate never prices one. */
export const SKY_TIP_TOKEN: TipTokenPrice = PAR_TIP_TOKEN

/** Gas depends on whether the tip transfer writes a nonzero balance, not on the amount, so 1 wei prices any tip. */
const SIMULATION_TIP = 1n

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
  constructor(
    readonly tip: Pick<RelayerTipEstimate, "relayerTip">,
    readonly escrowFunding: bigint,
  ) {
    super(
      `sky savings: the relayer tip ${tip.relayerTip} leaves nothing of the ${escrowFunding} escrowed`,
    )
  }
}

export async function quoteSkyEscrowTip(
  client: Pick<
    PublicClient,
    "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract"
  >,
  deployment: SkyEscrowDeployment,
  args: {
    route: SkyRoute
    /** DAI the release leaves at the escrow. */
    escrowFunding: bigint
    /** Whoever sends the run in the simulation; any address. */
    sender: Address
  },
): Promise<RelayerTipEstimate> {
  const escrowArgs: SkyEscrowArgs = {
    route: args.route,
    recipientCommitment: SIMULATION_COMMITMENT,
    recoveryCommitment: SIMULATION_COMMITMENT,
    relayerTip: SIMULATION_TIP,
    nonce: SIMULATION_NONCE,
  }
  const escrow = predictSkyEscrowAddressLocally(deployment.skyEscrowFactory, escrowArgs)
  const [balanceOfSlot, ethUsdFeed] = await Promise.all([
    findBalanceOfSlot(client, deployment.dai),
    client.readContract({
      address: deployment.withdrawalSubsidy,
      abi: PlainWithdrawalSubsidyAbi,
      functionName: "PRICE_FEED",
    }),
  ])
  const tip = await quoteL1OperationTip(client, {
    executor: deployment.operationExecutor,
    sender: args.sender,
    eth: { feed: ethUsdFeed },
    token: SKY_TIP_TOKEN,
    payout: SIMULATION_TIP,
    operation: {
      target: deployment.skyEscrowFactory,
      calldata: encodeSkyEscrowDeploy(escrowArgs),
      payoutToken: deployment.dai,
    },
    stateOverrides: [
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
 * itself, so the escrow tip cannot pay for the release. A release cannot be simulated before its proof lands, so
 * oxide's quote prices its measured gas.
 */
export async function quoteSkyReleaseTip(
  client: Pick<PublicClient, "call" | "getBlock" | "estimateMaxPriorityFeePerGas" | "readContract">,
  /** The source deployment's withdrawal subsidy, which the release claims. */
  withdrawalSubsidy: Address,
  route: SkyRoute,
): Promise<RelayerTipEstimate & { subsidy: bigint }> {
  const [block, feed, feeValues] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    client.readContract({
      address: withdrawalSubsidy,
      abi: PlainWithdrawalSubsidyAbi,
      functionName: "PRICE_FEED",
    }),
    estimateL1OperationFeeValues(client),
  ])
  const baseFee = block.baseFeePerGas ?? 0n
  const [prices, quoted] = await Promise.all([
    readTipPrices(client, { eth: { feed }, token: SKY_TIP_TOKEN }),
    // The subsidy pays at the release's gas price: the base fee plus the relayer's priority fee.
    client.call({
      to: withdrawalSubsidy,
      data: encodeFunctionData({
        abi: PlainWithdrawalSubsidyAbi,
        functionName: "quoteSubsidy",
        args: [WITHDRAWAL_FLOW],
      }),
      gasPrice: baseFee + feeValues.maxPriorityFeePerGas,
    }),
  ])
  const subsidy = quoted.data
    ? decodeFunctionResult({
        abi: PlainWithdrawalSubsidyAbi,
        functionName: "quoteSubsidy",
        data: quoted.data,
      })
    : 0n
  const gasUsed = SKY_RELEASE_GAS[route]
  // The relayer covers the two gas-cost words of the executor call, as oxide's quote does.
  const minPayout = tipQuote(prices, {
    gasToCover: gasUsed + 2n * UINT256_EXTRA_CALLDATA_GAS,
    block,
    feeValues,
  })
  // The margin covers the whole release: the subsidy is capped and can drain, so it need not rise with gas.
  return {
    relayerTip: netOfSubsidy(withTipMargin(minPayout), subsidy),
    minPayout,
    gasUsed,
    maxFeePerGas: feeValues.maxFeePerGas,
    usdPerEth: prices.usdPerEth,
    baseFee,
    priorityFee: feeValues.maxPriorityFeePerGas,
    subsidy,
  }
}

export interface SkyEscrowMoveArgs {
  /** Main's broadcaster binding, on both routes: Main's relayer runs every Sky escrow. */
  broadcaster: L1OperationBroadcaster & { address: AztecAddress }
  factory: Address
  /** What the escrow holds and tips in. */
  dai: Address
  /** The account that burns. */
  from: AztecAddress
  /** The source portal, which releases the burn. */
  portal: Address
  /** The executor the burn pays, which must deliver DAI to the escrow, and its fee as priced. */
  executor: { address: Address; fee: bigint }
  amount: bigint
  route: SkyRoute
  /** The secret hash of the deposit the escrow makes. */
  recipientCommitment: Hex
  recovery: SwapRecovery
  nonce: Hex
  /** DAI the escrow pays whoever runs it. */
  escrowTip: bigint
  /** DAI the release pays the relayer. */
  releaseTip: bigint
}

export interface SkyEscrowMove {
  /** The counterfactual escrow the burn pays. */
  escrow: Address
  args: SkyEscrowArgs
  /** The burn's `WithdrawalOptions.escrow`. */
  options: NonNullable<WithdrawalOptions["escrow"]>
}

/**
 * The burn into a counterfactual Sky escrow, and the L1 operation that runs the escrow once the
 * release has paid it its DAI. Throws `SkyTipExceedsFundingError` when the escrow tip would take
 * all the escrow receives.
 */
export function buildSkyEscrowMove(move: SkyEscrowMoveArgs): SkyEscrowMove {
  const executor = { address: EthAddress.fromString(move.executor.address), fee: move.executor.fee }
  // A move's burn pays no prover tip.
  const funding = { amount: move.amount, withdrawalRelayerTip: move.releaseTip, proverTip: 0n }
  // What the escrow receives before its own tip.
  const escrowFunding = checkedEscrowFunding({
    ...funding,
    plainWithdrawalExecutor: executor,
    relayerTip: 0n,
  })
  if (move.escrowTip >= escrowFunding)
    throw new SkyTipExceedsFundingError({ relayerTip: move.escrowTip }, escrowFunding)
  const built = buildSkyEscrowWithdrawal({
    ...funding,
    broadcaster: move.broadcaster,
    skyEscrowFactory: EthAddress.fromString(move.factory),
    dai: EthAddress.fromString(move.dai),
    from: move.from,
    withdrawalExecutor: executor,
    portal: EthAddress.fromString(move.portal),
    route: move.route,
    recipientCommitment: move.recipientCommitment,
    recoveryAccount: EthAddress.fromString(move.recovery.account),
    relayerTip: move.escrowTip,
    nonce: move.nonce,
    recoverySalt: move.recovery.salt,
  })
  return {
    escrow: built.escrow.toString() as Address,
    args: built.escrowArgs,
    options: {
      escrow: built.escrow,
      userPayload: built.operation.userPayload,
      l1Operation: built.l1Operation,
      broadcaster: move.broadcaster.address.toString(),
      sky: { ...built.escrowArgs, factory: move.factory },
      executor: move.executor.address,
      withdrawalFee: move.executor.fee,
    },
  }
}

/** What became of an escrow's DAI: its factory ran it, or its recovery account took it back. */
export type SkyEscrowOutcome =
  | { kind: "ran" }
  | {
      kind: "recovered"
      txHash: Hash
      /** What it took back: DAI, sUSDS, or the zero address for ETH. */
      token: Address
      to: Address
      blockNumber: bigint
    }

/**
 * The escrow's outcome in `fromBlock..toBlock`, from the factory's `EscrowExecuted` or the escrow's
 * `EscrowRecovered`; undefined while it waits. The caller bounds the range to what its provider
 * serves. A run wins: a recovery after it took back only what reached the escrow later.
 */
export async function readSkyEscrowOutcome(
  client: Pick<PublicClient, "getContractEvents">,
  args: { factory: Address; escrow: Address; fromBlock: bigint; toBlock: bigint },
): Promise<SkyEscrowOutcome | undefined> {
  const { factory, escrow, fromBlock, toBlock } = args
  const [ran, recovered] = await Promise.all([
    client.getContractEvents({
      address: factory,
      abi: SkyEscrowFactoryAbi,
      eventName: "EscrowExecuted",
      args: { escrow },
      fromBlock,
      toBlock,
      strict: true,
    }),
    client.getContractEvents({
      address: escrow,
      abi: SkyEscrowAbi,
      eventName: "EscrowRecovered",
      fromBlock,
      toBlock,
      strict: true,
    }),
  ])
  if (ran.length > 0) return { kind: "ran" }
  const [back] = recovered
  return (
    back && {
      kind: "recovered",
      txHash: back.transactionHash,
      token: back.args.token,
      to: back.args.target,
      blockNumber: back.blockNumber,
    }
  )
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
