/**
 * Unstake: the staking account signs a zero-fee UserOp, and a relayer runs it inside the stake escrow factory's
 * `runWithUserOp`, which then runs the escrow. The UserOp binds itself to that escrow with `confirmLeg`, so it does
 * nothing anywhere else. The staking account never holds ETH.
 */
import {
  StakeEscrowAbi,
  StakeEscrowFactoryAbi,
  encodeConfirmLeg,
  encodeRegisterFinish,
  encodeRunWithUserOp,
  predictStakeEscrowAddressLocally,
  type PackedUserOperation,
  type StakeEscrowArgs,
} from "@oxide/experiments/stake/stake_escrow.js"
import {
  CANONICAL_ENTRY_POINT_V08,
  EntryPointAbi,
  buildUserOp,
  encodeAccountInitCode,
  encodeExecuteBatch,
  getUserOpHash,
  signK1UserOpHash,
  type Call,
} from "@oxide/l1-contracts"
import {
  encodeFunctionData,
  erc20Abi,
  erc4626Abi,
  numberToHex,
  parseAbi,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  type StateOverride,
} from "viem"
import { L1_OPERATION_TIP_MARGIN_BPS } from "@obsidion/core/constants"
import type { FunctionCall } from "@aztec/stdlib/abi"
import { EthAddress } from "@aztec/foundation/eth-address"
import { broadcastL1Operation } from "@oxide/oxide-client/broadcaster_calls.js"
import { L1OperationCondition } from "@oxide/oxide-lib/l1_operation_calldata.js"
import type { BroadcasterContract } from "@obsidion/contracts"
import { quoteEitherExecutor } from "./l1OperationQuote.js"
import {
  findBalanceOfSlot,
  mappingSlot,
  type RelayerTipEstimate,
} from "./swapOnWithdrawSimulator.js"

export type { PackedUserOperation } from "@oxide/experiments/stake/stake_escrow.js"

/** One sequence of UserOp nonces per kind of action, so a pending paid call never blocks an unstake. */
export const UNSTAKE_NONCE_KEY = 0n
export const QUEUE_NONCE_KEY = 1n

/** The staking vault's exit queue: requests are final once made. */
export const exitQueueAbi = parseAbi([
  "struct Request { address owner; address receiver; uint256 shares; }",
  "function request(uint256 shares, address receiver) returns (uint256 id)",
  "function head() view returns (uint256)",
  "function requestsLength() view returns (uint256)",
  "function requestAt(uint256 id) view returns (Request)",
  "function pendingShares() view returns (uint256)",
  "event Requested(uint256 indexed id, address indexed owner, address indexed receiver, uint256 shares)",
  "event Fulfilled(uint256 indexed id, address indexed receiver, uint256 shares, uint256 assets)",
])

/** The vault's optional rule allocator: anyone starts an exit for a short queue. */
export const ruleAllocatorAbi = parseAbi([
  "function exitForQueue() returns (bool started)",
  "function reservedIdle() view returns (uint256)",
  "function adapter() view returns (address)",
  "function rollup() view returns (address)",
])

const stakingAdapterAbi = parseAbi([
  "struct Stake { address slot; address attester; uint256 providerId; uint256 principal; bool seenInRollup; bool closed; }",
  "function stakesLength() view returns (uint256)",
  "function stakeAt(uint256 stakeIndex) view returns (Stake)",
  "function stakeValue(uint256 stakeIndex) view returns (uint256)",
])

const rollupExitAbi = parseAbi([
  "struct Exit { uint256 withdrawalId; uint256 amount; uint256 exitableAt; address recipientOrWithdrawer; bool isRecipient; bool exists; }",
  "function getStatus(address attester) view returns (uint8)",
  "function getExit(address attester) view returns (Exit)",
])

/** `Status` in the Aztec rollup. */
const ROLLUP_STATUS_NONE = 0
const ROLLUP_STATUS_EXITING = 3

/** Releases finished exits, pays the queue and runs the finish escrows it paid, for their tips. */
export const queueFinisherAbi = parseAbi([
  "struct Release { uint256 providerId; uint256[] stakeIndexes; uint256 assets; }",
  "function finish(Release[] releases, uint256 fulfillCount, bytes[] escrowRuns) returns (uint256 tips)",
])

export const stakePriceOracleAbi = parseAbi([
  "function assetToDai(uint256 assets) view returns (uint256)",
  "function ethToDai(uint256 wei) view returns (uint256)",
])

const BPS = 10_000n
/**
 * UserOp gas limits. The UserOp pays no fee, so a limit costs the user nothing; the relayer pays only the gas used.
 * They are sized for state-creation gas costs on L1 (Amsterdam): the account's clone deploy alone takes about 320k.
 */
const VERIFICATION_GAS = 300_000n
const VERIFICATION_GAS_WITH_DEPLOY = 1_200_000n
const CALL_GAS_BASE = 500_000n
const CALL_GAS_PER_CALL = 400_000n
const PRE_VERIFICATION_GAS = 60_000n
/** The tip a simulation offers: gas is the same for any nonzero tip. */
const SIMULATION_TIP = 1n
/** A finish runs days later: its tip may rise to this many times today's base fee before it waits. */
const FINISH_BASE_FEE_HEADROOM = 3n

export interface UnstakeDeployment {
  stakeEscrowFactory: Address
  stakeVault: Address
  operationExecutor: Address
  dai: Address
  accountFactory: Address
  stakeExitQueue: Address
  /** The rule allocator, when the vault has one: requests then start exits in the same transaction. */
  ruleAllocator?: Address
}

/** What the escrow implementation fixes for every finish: read once from chain. */
export interface StakeEscrowSettings {
  priceOracle: Address
  finishGas: bigint
  finishTipMarginBps: bigint
  finishMaxSlippageBps: bigint
}

export async function readStakeEscrowSettings(
  client: Pick<PublicClient, "readContract">,
  factory: Address,
): Promise<StakeEscrowSettings> {
  const implementation = await client.readContract({
    address: factory,
    abi: StakeEscrowFactoryAbi,
    functionName: "IMPLEMENTATION",
  })
  const read = <
    N extends "PRICE_ORACLE" | "FINISH_GAS" | "FINISH_TIP_MARGIN_BPS" | "FINISH_MAX_SLIPPAGE_BPS",
  >(
    functionName: N,
  ) => client.readContract({ address: implementation, abi: StakeEscrowAbi, functionName })
  const [priceOracle, finishGas, finishTipMarginBps, finishMaxSlippageBps] = await Promise.all([
    read("PRICE_ORACLE"),
    read("FINISH_GAS"),
    read("FINISH_TIP_MARGIN_BPS"),
    read("FINISH_MAX_SLIPPAGE_BPS"),
  ])
  return {
    priceOracle: priceOracle as Address,
    finishGas: finishGas as bigint,
    finishTipMarginBps: finishTipMarginBps as bigint,
    finishMaxSlippageBps: finishMaxSlippageBps as bigint,
  }
}

/** Free AZTEC the vault can pay unstakes from now: idle less what the rule allocator keeps back for the queue. */
export async function readFreeAssets(
  client: Pick<PublicClient, "readContract">,
  deployment: Pick<UnstakeDeployment, "stakeVault" | "ruleAllocator">,
): Promise<bigint> {
  const asset = await client.readContract({
    address: deployment.stakeVault,
    abi: erc4626Abi,
    functionName: "asset",
  })
  const [idle, reserved] = await Promise.all([
    client.readContract({
      address: asset,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [deployment.stakeVault],
    }),
    deployment.ruleAllocator
      ? client.readContract({
          address: deployment.ruleAllocator,
          abi: ruleAllocatorAbi,
          functionName: "reservedIdle",
        })
      : Promise.resolve(0n),
  ])
  return idle > reserved ? idle - reserved : 0n
}

/** The value in DAI of `assets` at the price oracle: the reference both legs' slippage is measured against. */
export function assetsToDai(
  client: Pick<PublicClient, "readContract">,
  oracle: Address,
  assets: bigint,
): Promise<bigint> {
  return client.readContract({
    address: oracle,
    abi: stakePriceOracleAbi,
    functionName: "assetToDai",
    args: [assets],
  })
}

/**
 * The most a finish escrow may tip: its gas at a few times today's base fee, in DAI, plus the escrow's margin. The
 * escrow pays cost plus margin at the finish, up to this.
 */
export async function finishMaxTip(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  settings: StakeEscrowSettings,
): Promise<bigint> {
  const block = await client.getBlock({ blockTag: "latest" })
  const wei = settings.finishGas * (block.baseFeePerGas ?? 0n) * FINISH_BASE_FEE_HEADROOM
  const cost = await client.readContract({
    address: settings.priceOracle,
    abi: stakePriceOracleAbi,
    functionName: "ethToDai",
    args: [wei],
  })
  return (cost * (BPS + settings.finishTipMarginBps)) / BPS
}

/** The exit queue tranche a request pays to: its finish escrow. */
export interface QueueTranche {
  shares: bigint
  finish: StakeEscrowArgs
}

/** The calls the staking account makes in one UserOp, bound to the escrow `leg`. */
export function unstakeCalls(
  deployment: UnstakeDeployment,
  params: {
    leg: Address
    /** Shares sold now: moved to `leg`. Zero for a paid call. */
    nowShares: bigint
    tranches: readonly QueueTranche[]
  },
): Call[] {
  const calls: Call[] = []
  if (params.nowShares > 0n) {
    calls.push({
      target: deployment.stakeVault,
      value: 0n,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [params.leg, params.nowShares],
      }),
    })
  }
  if (params.tranches.length > 0) {
    const total = params.tranches.reduce((sum, t) => sum + t.shares, 0n)
    calls.push({
      target: deployment.stakeVault,
      value: 0n,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [deployment.stakeExitQueue, total],
      }),
    })
    for (const tranche of params.tranches) {
      const escrow = predictStakeEscrowAddressLocally(deployment.stakeEscrowFactory, tranche.finish)
      calls.push(
        {
          target: deployment.stakeExitQueue,
          value: 0n,
          data: encodeFunctionData({
            abi: exitQueueAbi,
            functionName: "request",
            args: [tranche.shares, escrow],
          }),
        },
        {
          target: deployment.stakeEscrowFactory,
          value: 0n,
          data: encodeRegisterFinish(tranche.finish),
        },
      )
    }
    if (deployment.ruleAllocator) {
      calls.push({
        target: deployment.ruleAllocator,
        value: 0n,
        data: encodeFunctionData({ abi: ruleAllocatorAbi, functionName: "exitForQueue" }),
      })
    }
  }
  calls.push({
    target: deployment.stakeEscrowFactory,
    value: 0n,
    data: encodeConfirmLeg(params.leg),
  })
  return calls
}

/** The account's next nonce under `key`. */
export async function readUserOpNonce(
  client: Pick<PublicClient, "readContract">,
  account: Address,
  key: bigint,
): Promise<bigint> {
  return (await client.readContract({
    address: CANONICAL_ENTRY_POINT_V08,
    abi: EntryPointAbi,
    functionName: "getNonce",
    args: [account, key],
  } as never)) as bigint
}

/**
 * A zero-fee UserOp of the staking account, signed with its bootstrap key. It deploys the account on its first use.
 * `nonce` pins a retry to the same nonce, so at most one attempt runs.
 */
export async function signStakingUserOp(
  client: Pick<PublicClient, "readContract" | "getCode">,
  params: {
    account: Address
    accountFactory: Address
    bootstrap: PrivateKeyAccount
    calls: Call[]
    nonceKey: bigint
    nonce?: bigint
  },
): Promise<PackedUserOperation> {
  const [code, nonce] = await Promise.all([
    client.getCode({ address: params.account }),
    params.nonce ?? readUserOpNonce(client, params.account, params.nonceKey),
  ])
  const deployed = !!code && code !== "0x"
  const unsigned = buildUserOp({
    sender: params.account,
    nonce,
    callData: encodeExecuteBatch(params.calls),
    ...(deployed
      ? {}
      : { initCode: encodeAccountInitCode(params.accountFactory, params.bootstrap.address) }),
    gas: {
      verificationGasLimit: deployed ? VERIFICATION_GAS : VERIFICATION_GAS_WITH_DEPLOY,
      callGasLimit: CALL_GAS_BASE + CALL_GAS_PER_CALL * BigInt(params.calls.length),
      preVerificationGas: PRE_VERIFICATION_GAS,
      maxFeePerGas: 0n,
      maxPriorityFeePerGas: 0n,
    },
  })
  const hash = await getUserOpHash(client as PublicClient, CANONICAL_ENTRY_POINT_V08, unsigned)
  return { ...unsigned, signature: await signK1UserOpHash(params.bootstrap, hash) }
}

/**
 * The relayer tip that runs `runWithUserOp` for a leg, priced on current L1 state by simulating the relayer's exact
 * call. `signFor` signs the UserOp against the escrow that a tip of `tip` gives, since the tip is in the escrow's
 * address. A paid call is simulated with its escrow funded by state override.
 */
export async function quoteLegTip(
  client: Pick<
    PublicClient,
    "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract" | "call"
  >,
  deployment: UnstakeDeployment & { ethUsdFeed: Address },
  params: {
    argsFor: (tip: bigint) => StakeEscrowArgs
    signFor: (args: StakeEscrowArgs) => Promise<PackedUserOperation>
    /** DAI a paid call's escrow will hold. */
    paidFunding?: bigint
  },
): Promise<RelayerTipEstimate> {
  const simulated = params.argsFor(SIMULATION_TIP)
  const op = await params.signFor(simulated)
  const stateOverrides =
    params.paidFunding !== undefined
      ? await fundingOverride(client, deployment, simulated, params.paidFunding)
      : undefined
  const quote = await quoteEitherExecutor(client, {
    executor: deployment.operationExecutor,
    sender: deployment.operationExecutor,
    ethUsdFeed: deployment.ethUsdFeed,
    payout: SIMULATION_TIP,
    operation: {
      target: deployment.stakeEscrowFactory,
      calldata: encodeRunWithUserOp(op, simulated),
      payoutToken: deployment.dai,
    },
    ...(stateOverrides ? { stateOverrides } : {}),
  })
  return {
    relayerTip: (quote.minPayout * L1_OPERATION_TIP_MARGIN_BPS + 9_999n) / BPS,
    minPayout: quote.minPayout,
    gasUsed: quote.gasUsed,
    maxFeePerGas: quote.maxFeePerGas,
    usdPerEth: quote.usdPerEth,
    baseFee: quote.baseFeePerGas,
    priorityFee: quote.maxPriorityFeePerGas,
  }
}

async function fundingOverride(
  client: Pick<PublicClient, "readContract" | "call">,
  deployment: Pick<UnstakeDeployment, "dai" | "stakeEscrowFactory">,
  args: StakeEscrowArgs,
  funding: bigint,
): Promise<StateOverride> {
  const slot = await findBalanceOfSlot(client, deployment.dai)
  const escrow = predictStakeEscrowAddressLocally(deployment.stakeEscrowFactory, args)
  return [
    {
      address: deployment.dai,
      stateDiff: [{ slot: mappingSlot(escrow, slot), value: numberToHex(funding, { size: 32 }) }],
    },
  ]
}

/** The L1 operation calldata a relayer runs for a leg. */
export const encodeUnstakeRun = (op: PackedUserOperation, args: StakeEscrowArgs): Hex =>
  encodeRunWithUserOp(op, args)

/** Exit queue requests the vault has not paid yet whose receiver is one of `escrows`. */
export async function readPendingRequests(
  client: Pick<PublicClient, "readContract">,
  queue: Address,
  escrows: readonly Address[],
): Promise<Map<Address, { id: bigint; shares: bigint; ahead: bigint }>> {
  const wanted = new Set(escrows.map((e) => e.toLowerCase()))
  const [head, length] = await Promise.all([
    client.readContract({ address: queue, abi: exitQueueAbi, functionName: "head" }),
    client.readContract({ address: queue, abi: exitQueueAbi, functionName: "requestsLength" }),
  ])
  const out = new Map<Address, { id: bigint; shares: bigint; ahead: bigint }>()
  let ahead = 0n
  for (let id = head; id < length; id++) {
    const request = await client.readContract({
      address: queue,
      abi: exitQueueAbi,
      functionName: "requestAt",
      args: [id],
    })
    if (request.shares === 0n) continue
    if (wanted.has(request.receiver.toLowerCase()))
      out.set(request.receiver, { id, shares: request.shares, ahead })
    ahead++
  }
  return out
}

export interface ExitRelease {
  providerId: bigint
  stakeIndexes: bigint[]
  assets: bigint
}

/** The vault's exits that can be released now: their delay is over, or their slot still holds AZTEC. */
export async function readReleasableExits(
  client: Pick<PublicClient, "readContract" | "getBlock">,
  ruleAllocator: Address,
): Promise<ExitRelease[]> {
  const [adapter, rollup, block] = await Promise.all([
    client.readContract({ address: ruleAllocator, abi: ruleAllocatorAbi, functionName: "adapter" }),
    client.readContract({ address: ruleAllocator, abi: ruleAllocatorAbi, functionName: "rollup" }),
    client.getBlock({ blockTag: "latest" }),
  ])
  const asset = await client.readContract({
    address: adapter,
    abi: parseAbi(["function asset() view returns (address)"]),
    functionName: "asset",
  })
  const length = await client.readContract({
    address: adapter,
    abi: stakingAdapterAbi,
    functionName: "stakesLength",
  })
  const out: ExitRelease[] = []
  for (let i = 0n; i < length; i++) {
    const stake = await client.readContract({
      address: adapter,
      abi: stakingAdapterAbi,
      functionName: "stakeAt",
      args: [i],
    })
    if (stake.closed) continue
    const [status, exit, slotBalance] = await Promise.all([
      client.readContract({
        address: rollup,
        abi: rollupExitAbi,
        functionName: "getStatus",
        args: [stake.attester],
      }),
      client.readContract({
        address: rollup,
        abi: rollupExitAbi,
        functionName: "getExit",
        args: [stake.attester],
      }),
      client.readContract({
        address: asset,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [stake.slot],
      }),
    ])
    const ready =
      (status === ROLLUP_STATUS_EXITING && exit.exitableAt <= block.timestamp) ||
      (status === ROLLUP_STATUS_NONE && slotBalance > 0n)
    if (!ready) continue
    const assets = await client.readContract({
      address: adapter,
      abi: stakingAdapterAbi,
      functionName: "stakeValue",
      args: [i],
    })
    if (assets > 0n) out.push({ providerId: stake.providerId, stakeIndexes: [i], assets })
  }
  return out
}

/** The backup finish a wallet posts: release finished exits, pay the queue, and run its own finish escrows. */
export function encodeFinishRun(
  releases: readonly ExitRelease[],
  escrows: readonly StakeEscrowArgs[],
  fulfillCount = 10n,
): Hex {
  const runs = escrows.map((args) =>
    encodeFunctionData({
      abi: StakeEscrowFactoryAbi,
      functionName: "deployAndExecute",
      args: [args],
    }),
  )
  return encodeFunctionData({
    abi: queueFinisherAbi,
    functionName: "finish",
    args: [releases.map((r) => ({ ...r })), fulfillCount, runs],
  })
}

/**
 * The calls that broadcast an L1 operation for the relayer to run as soon as it pays: the leg of an unstake, or a
 * backup finish. The broadcast is private: its public event names the broadcaster, not the sender.
 */
export async function immediateL1OperationCalls(
  broadcaster: BroadcasterContract,
  operation: { target: Address; calldata: Hex; payoutToken: Address },
): Promise<FunctionCall[]> {
  const interaction = broadcastL1Operation(broadcaster, {
    target: EthAddress.fromString(operation.target),
    payoutToken: EthAddress.fromString(operation.payoutToken),
    calldata: Buffer.from(operation.calldata.slice(2), "hex"),
    condition: L1OperationCondition.immediate(),
  })
  return (await interaction.request()).calls
}

const exitDelayAbi = parseAbi([
  "function getExitDelay() view returns (uint256)",
  "function getGSE() view returns (address)",
  "function getGovernance() view returns (address)",
  "function getConfiguration() view returns (((uint256 lockDelay, uint256 lockAmount) proposeConfig, uint256 votingDelay, uint256 votingDuration, uint256 executionDelay, uint256 gracePeriod, uint256 quorum, uint256 requiredYeaMargin, uint256 minimumVotes))",
])

/** A validator's exit delay, in seconds, read from chain. */
export interface ExitDelays {
  rollup: bigint
  /** Governance's withdrawal delay: `votingDelay / 5 + votingDuration + executionDelay`. */
  governance: bigint
  /** The one that applies: the longer of the two. */
  effective: bigint
}

/** The exit delay of the vault's rollup: the longer of the rollup's own and its governance's withdrawal delay. */
export async function readExitDelays(
  client: Pick<PublicClient, "readContract">,
  ruleAllocator: Address,
): Promise<ExitDelays> {
  const rollup = await client.readContract({
    address: ruleAllocator,
    abi: ruleAllocatorAbi,
    functionName: "rollup",
  })
  const [rollupDelay, gse] = await Promise.all([
    client.readContract({ address: rollup, abi: exitDelayAbi, functionName: "getExitDelay" }),
    client.readContract({ address: rollup, abi: exitDelayAbi, functionName: "getGSE" }),
  ])
  const governance = await client.readContract({
    address: gse,
    abi: exitDelayAbi,
    functionName: "getGovernance",
  })
  const config = await client.readContract({
    address: governance,
    abi: exitDelayAbi,
    functionName: "getConfiguration",
  })
  const governanceDelay = config.votingDelay / 5n + config.votingDuration + config.executionDelay
  return {
    rollup: rollupDelay,
    governance: governanceDelay,
    effective: rollupDelay > governanceDelay ? rollupDelay : governanceDelay,
  }
}
