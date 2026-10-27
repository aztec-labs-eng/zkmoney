/**
 * Bridge-on-withdraw through a `CCTPBridgeEscrow`: the escrow swaps its DAI to USDC on the 3pool and burns it through
 * CCTP V2, to a recipient on another chain or, on the HyperCore route, to a HyperCore spot account. The run pays
 * whoever sends it a DAI tip, priced as the Sky escrow's is: the relayer's exact `OperationExecutor.execute`,
 * simulated against the counterfactual escrow funded by state override.
 */
import {
  CCTPBridgeEscrowFactoryAbi,
  CCTP_HYPEREVM_DOMAIN,
  CctpBridgeRoute,
  CctpFinality,
  PlainWithdrawalSubsidyAbi,
  encodeCctpBridgeEscrowDeploy,
  encodeEscrowRecoverERC20,
  predictCctpBridgeEscrowAddressLocally,
  type CctpBridgeEscrowArgs,
} from "@oxide/l1-contracts"
import {
  encodeFunctionData,
  keccak256,
  multicall3Abi,
  numberToHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { MULTICALL3_ADDRESS } from "../services/sipaClaim.js"
import { quoteL1OperationTip, type RelayerTipEstimate } from "./l1OperationQuote.js"
import type { SwapEscrowCall, SwapRecovery } from "./swapOnWithdraw.js"
import { findBalanceOfSlot, mappingSlot } from "./swapOnWithdrawSimulator.js"
import { PAR_TIP_TOKEN } from "./tipQuote.js"

export type { CctpBridgeEscrowArgs } from "@oxide/l1-contracts"
export {
  CCTP_HYPEREVM_DOMAIN,
  CctpBridgeRoute,
  CctpFinality,
  predictCctpBridgeEscrowAddressLocally,
}

const SIMULATION_COMMITMENT = `0x00${keccak256(
  new TextEncoder().encode("obsidion.cctp-bridge.simulation"),
).slice(4)}` as const
const SIMULATION_NONCE = keccak256(
  new TextEncoder().encode("obsidion.cctp-bridge.simulation-nonce"),
)
/** Gas does not depend on the tip's size, so 1 wei prices any tip. */
const SIMULATION_TIP = 1n

export interface CctpEscrowDeployment {
  cctpBridgeEscrowFactory: Address
  operationExecutor: Address
  /** What the escrow holds and pays its tip in. */
  dai: Address
  /** A withdrawal subsidy on the same chain; its `PRICE_FEED` prices the relayer's gas. */
  withdrawalSubsidy: Address
}

/** The escrow would hold too little to pay the tip that runs it. */
export class CctpTipExceedsFundingError extends RangeError {
  constructor(readonly tip: RelayerTipEstimate, readonly escrowFunding: bigint) {
    super(
      `cctp bridge: the relayer tip ${tip.relayerTip} leaves nothing of the ${escrowFunding} escrowed`,
    )
  }
}

/** The relayer's floor for running the escrow, with the wallet's margin. */
export async function quoteCctpEscrowTip(
  client: Pick<
    PublicClient,
    "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks" | "readContract"
  >,
  deployment: CctpEscrowDeployment,
  args: {
    route: CctpBridgeRoute
    destinationDomain: number
    /** The recipient the run burns to; any nonzero address prices the same. */
    recipient: Address
    minFinalityThreshold: CctpFinality
    /** DAI the release leaves at the escrow. */
    escrowFunding: bigint
    /** Whoever sends the run in the simulation; any address. */
    sender: Address
  },
): Promise<RelayerTipEstimate> {
  const escrowArgs: CctpBridgeEscrowArgs = {
    route: args.route,
    destinationDomain: args.destinationDomain,
    recipient: args.recipient,
    minFinalityThreshold: args.minFinalityThreshold,
    maxFee: 0n,
    recoveryCommitment: SIMULATION_COMMITMENT,
    relayerTip: SIMULATION_TIP,
    nonce: SIMULATION_NONCE,
  }
  const escrow = predictCctpBridgeEscrowAddressLocally(
    deployment.cctpBridgeEscrowFactory,
    escrowArgs,
  )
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
    token: PAR_TIP_TOKEN,
    payout: SIMULATION_TIP,
    operation: {
      target: deployment.cctpBridgeEscrowFactory,
      calldata: encodeCctpBridgeEscrowDeploy(escrowArgs),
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
    throw new CctpTipExceedsFundingError(tip, args.escrowFunding)
  return tip
}

/** Run a CCTP escrow nobody relayed: `deployAndExecute(args)`, which pays the sender its tip. Any EOA can send it. */
export function buildCctpEscrowRunCall(
  factory: Address,
  args: CctpBridgeEscrowArgs,
): SwapEscrowCall {
  return { to: factory, data: encodeCctpBridgeEscrowDeploy(args) }
}

/**
 * `recoverERC20` on a CCTP escrow, signed by its recovery account. An escrow that never ran has no code, so the
 * factory's deploy-only `deploy` and the recovery ride one Multicall3 `aggregate3`, as the swap escrow's do.
 */
export function buildCctpEscrowRecoverCall(params: {
  deployed: boolean
  factory: Address
  escrow: Address
  args: CctpBridgeEscrowArgs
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
    abi: CCTPBridgeEscrowFactoryAbi,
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
