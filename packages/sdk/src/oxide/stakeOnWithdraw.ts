/**
 * Stake-on-withdraw: a burn into a `StakeEscrow` that swaps the DAI to the staking asset and deposits it into the
 * staking vault for the user's staking account. The relayer tip is priced the way the Sky escrow's is, by oxide's
 * relayer quote against the counterfactual escrow funded by state override; the same override measures the shares.
 */
import {
  StakeEscrowFactoryAbi,
  encodeStakeEscrowDeploy,
  predictStakeEscrowAddressLocally,
  stakeEscrowArgs,
  type StakeEscrowArgs,
} from "@oxide/experiments/stake/stake_escrow.js"
import { WithdrawalSubsidyAbi, encodeEscrowRecoverERC20 } from "@oxide/l1-contracts"
import {
  decodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  erc4626Abi,
  keccak256,
  multicall3Abi,
  numberToHex,
  type Address,
  type Hex,
  type PublicClient,
  type StateOverride,
} from "viem"
import { L1_OPERATION_TIP_MARGIN_BPS } from "@obsidion/core/constants"
import { MULTICALL3_ADDRESS } from "../services/sipaClaim.js"
import { quoteEitherExecutor } from "./l1OperationQuote.js"
import type { SwapEscrowCall, SwapRecovery } from "./swapOnWithdraw.js"
import {
  findBalanceOfSlot,
  mappingSlot,
  type RelayerTipEstimate,
} from "./swapOnWithdrawSimulator.js"

export type { StakeEscrowArgs } from "@oxide/experiments/stake/stake_escrow.js"

/** The run never opens the recovery commitment; it only has to be nonzero. */
const SIMULATION_RECOVERY_COMMITMENT = keccak256(
  new TextEncoder().encode("obsidion.stake-on-withdraw.recovery"),
)
const SIMULATION_NONCE = keccak256(new TextEncoder().encode("obsidion.stake-on-withdraw.nonce"))
/** Gas depends on whether the tip transfer writes a nonzero balance, not on the amount, so 1 wei prices any tip. */
const SIMULATION_TIP = 1n

const BPS = 10_000n

export interface StakeDeployment {
  stakeEscrowFactory: Address
  stakeVault: Address
  operationExecutor: Address
  /** What the escrow holds and pays its tip in. */
  dai: Address
  /** A withdrawal subsidy on the same chain; its `PRICE_FEED` prices the relayer's gas. */
  withdrawalSubsidy: Address
}

export interface StakeQuote extends RelayerTipEstimate {
  /** Vault shares the deposit mints to the receiver. */
  shares: bigint
  /** The staking asset those shares are worth now. */
  assets: bigint
}

/** The escrow would hold too little to pay the tip that runs it. */
export class StakeTipExceedsFundingError extends RangeError {
  constructor(readonly tip: RelayerTipEstimate, readonly escrowFunding: bigint) {
    super(
      `stake-on-withdraw: the relayer tip ${tip.relayerTip} leaves nothing of the ${escrowFunding} escrowed`,
    )
  }
}

/** The least shares a stake accepts: the quote less `slippageBps`. */
export function minStakeShares(shares: bigint, slippageBps: bigint): bigint {
  if (slippageBps < 0n || slippageBps >= BPS)
    throw new RangeError(`slippage ${slippageBps} bps is out of range`)
  return (shares * (BPS - slippageBps)) / BPS
}

/**
 * The tip that runs a stake escrow holding `escrowFunding` DAI, and the shares that run would mint to `receiver`,
 * both simulated on current L1 state.
 */
export async function quoteStake(
  client: Pick<
    PublicClient,
    "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract" | "call"
  >,
  deployment: StakeDeployment,
  args: {
    /** DAI the release leaves at the escrow. */
    escrowFunding: bigint
    /** The staking account the shares are minted to. */
    receiver: Address
    /** Whoever sends the run in the simulation; any address. */
    sender: Address
  },
): Promise<StakeQuote> {
  const [balanceOfSlot, ethUsdFeed] = await Promise.all([
    findBalanceOfSlot(client, deployment.dai),
    client.readContract({
      address: deployment.withdrawalSubsidy,
      abi: WithdrawalSubsidyAbi,
      functionName: "PRICE_FEED",
    }),
  ])
  const simulated = simulationArgs(args.receiver, SIMULATION_TIP)
  const quote = await quoteEitherExecutor(client, {
    executor: deployment.operationExecutor,
    sender: args.sender,
    ethUsdFeed,
    payout: SIMULATION_TIP,
    operation: {
      target: deployment.stakeEscrowFactory,
      calldata: encodeStakeEscrowDeploy(simulated),
      payoutToken: deployment.dai,
    },
    stateOverrides: fundingOverride(deployment, simulated, args.escrowFunding, balanceOfSlot),
  })
  const tip: RelayerTipEstimate = {
    relayerTip: (quote.minPayout * L1_OPERATION_TIP_MARGIN_BPS + 9_999n) / BPS,
    minPayout: quote.minPayout,
    gasUsed: quote.gasUsed,
    maxFeePerGas: quote.maxFeePerGas,
    usdPerEth: quote.usdPerEth,
    baseFee: quote.baseFeePerGas,
    priorityFee: quote.maxPriorityFeePerGas,
  }
  if (args.escrowFunding <= tip.relayerTip)
    throw new StakeTipExceedsFundingError(tip, args.escrowFunding)

  const final = simulationArgs(args.receiver, tip.relayerTip)
  const shares = await sharesMinted(
    client,
    deployment,
    final,
    fundingOverride(deployment, final, args.escrowFunding, balanceOfSlot),
  )
  const assets = await client.readContract({
    address: deployment.stakeVault,
    abi: erc4626Abi,
    functionName: "convertToAssets",
    args: [shares],
  })
  return { ...tip, shares, assets }
}

function simulationArgs(receiver: Address, relayerTip: bigint): StakeEscrowArgs {
  return stakeEscrowArgs({
    receiver,
    minShares: 0n,
    recoveryCommitment: SIMULATION_RECOVERY_COMMITMENT,
    relayerTip,
    nonce: SIMULATION_NONCE,
  })
}

function fundingOverride(
  deployment: StakeDeployment,
  args: StakeEscrowArgs,
  escrowFunding: bigint,
  balanceOfSlot: bigint,
): StateOverride {
  const escrow = predictStakeEscrowAddressLocally(deployment.stakeEscrowFactory, args)
  return [
    {
      address: deployment.dai,
      stateDiff: [
        {
          slot: mappingSlot(escrow, balanceOfSlot),
          value: numberToHex(escrowFunding, { size: 32 }),
        },
      ],
    },
  ]
}

/** The receiver's vault shares read before and after `deployAndExecute` in one Multicall3 `aggregate3`. */
async function sharesMinted(
  client: Pick<PublicClient, "call">,
  deployment: StakeDeployment,
  args: StakeEscrowArgs,
  stateOverride: StateOverride,
): Promise<bigint> {
  const balance = {
    target: deployment.stakeVault,
    allowFailure: false,
    callData: encodeFunctionData({
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [args.receiver],
    }),
  }
  const run = {
    target: deployment.stakeEscrowFactory,
    allowFailure: false,
    callData: encodeStakeEscrowDeploy(args),
  }
  const { data } = await client.call({
    to: MULTICALL3_ADDRESS,
    data: encodeFunctionData({
      abi: multicall3Abi,
      functionName: "aggregate3",
      args: [[balance, run, balance]],
    }),
    stateOverride,
  })
  if (!data) throw new Error("stake-on-withdraw: Multicall3 aggregate3 returned no data")
  const results = decodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", data })
  const read = (index: number) =>
    decodeAbiParameters([{ type: "uint256" }], results[index]!.returnData)[0]
  return read(2) - read(0)
}

/** Run a stake escrow nobody relayed: `deployAndExecute(args)`, which pays the sender its tip. Any EOA can send it. */
export function buildStakeEscrowRunCall(factory: Address, args: StakeEscrowArgs): SwapEscrowCall {
  return { to: factory, data: encodeStakeEscrowDeploy(args) }
}

/**
 * `recoverERC20` on a stake escrow, signed by its recovery account. An escrow that never ran has no code, so the
 * factory's deploy-only `deploy` and the recovery ride one Multicall3 `aggregate3`, as the swap escrow's do.
 */
export function buildStakeEscrowRecoverCall(params: {
  deployed: boolean
  factory: Address
  escrow: Address
  args: StakeEscrowArgs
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
    abi: StakeEscrowFactoryAbi,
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

/** What a staking account holds in the vault. */
export interface StakePosition {
  shares: bigint
  /** The staking asset the shares are worth now. */
  assets: bigint
  /** Shares the account has queued for exit; still the account's, still earning. */
  queuedShares: bigint
}

export async function readStakePosition(
  client: Pick<PublicClient, "readContract">,
  params: { stakeVault: Address; account: Address; queued?: bigint },
): Promise<StakePosition> {
  const shares = await client.readContract({
    address: params.stakeVault,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [params.account],
  })
  const queuedShares = params.queued ?? 0n
  const assets = await client.readContract({
    address: params.stakeVault,
    abi: erc4626Abi,
    functionName: "convertToAssets",
    args: [shares + queuedShares],
  })
  return { shares, assets, queuedShares }
}

/** A vault's realized APY: the growth of its share price over a trailing window, annualized. */
export interface StakeApy {
  /** Annualized growth as a fraction: 0.05 is 5%. Negative after a loss, such as slashing. */
  apy: number
  /** The seconds the measurement spans. */
  windowSeconds: number
}

/** The window the APY is measured over. A vault younger than this falls back to one day. */
export const STAKE_APY_WINDOW_SECONDS = 7 * 24 * 60 * 60
const STAKE_APY_MIN_WINDOW_SECONDS = 24 * 60 * 60
const L1_BLOCK_SECONDS = 12
const SECONDS_PER_YEAR = 365 * 24 * 60 * 60
const ONE_SHARE = 10n ** 18n
const GROWTH_PRECISION = 10n ** 12n

/**
 * The vault's realized APY from its share price now and a week ago (a day ago for a younger vault). Undefined when
 * the vault has less than a day of history, or the RPC cannot read past state.
 */
export async function readStakeApy(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  stakeVault: Address,
): Promise<StakeApy | undefined> {
  const latest = await client.getBlock({ blockTag: "latest" })
  const now = await sharePrice(client, stakeVault, latest.number)
  for (const window of [STAKE_APY_WINDOW_SECONDS, STAKE_APY_MIN_WINDOW_SECONDS]) {
    const back = BigInt(window / L1_BLOCK_SECONDS)
    if (latest.number <= back) continue
    const past = await client.getBlock({ blockNumber: latest.number - back })
    const then = await sharePrice(client, stakeVault, past.number).catch(() => 0n)
    const seconds = Number(latest.timestamp - past.timestamp)
    if (then === 0n || seconds < STAKE_APY_MIN_WINDOW_SECONDS) continue
    const growth = Number((now * GROWTH_PRECISION) / then) / Number(GROWTH_PRECISION)
    return { apy: growth ** (SECONDS_PER_YEAR / seconds) - 1, windowSeconds: seconds }
  }
  return undefined
}

const sharePrice = (
  client: Pick<PublicClient, "readContract">,
  stakeVault: Address,
  blockNumber: bigint,
): Promise<bigint> =>
  client.readContract({
    address: stakeVault,
    abi: erc4626Abi,
    functionName: "convertToAssets",
    args: [ONE_SHARE],
    blockNumber,
  })
