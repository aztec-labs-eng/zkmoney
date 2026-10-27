/**
 * Funding the wallet's Hyperliquid account from the private DAI balance, in one burn: the burn pays a counterfactual
 * `CCTPBridgeEscrow` on its HyperCore route, which swaps the DAI to USDC on the 3pool and burns it through CCTP V2
 * to HyperEVM. Circle's forwarder there credits the account's HyperCore spot balance. Relayers run both the release
 * and the escrow, each for a DAI tip, so the user holds no ETH, no HYPE and no USDC on any chain.
 */
import { EthAddress, type AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  CctpBridgeRoute,
  CctpFinality,
  quoteCctpEscrowTip,
  readPlainWithdrawalFee,
  type WithdrawalOptions,
} from "@obsidion/sdk"
import { fetchCctpFees, type CctpFee } from "@oxide/oxide-client/withdraw_escrows/cctp_api.js"
import {
  buildCctpBridgeOnWithdraw,
  hyperCoreDestination,
  quoteCctpBridge,
  type CctpBridgeDestination,
} from "@oxide/oxide-client/withdraw_escrows/cctp_bridge.js"
import { checkedEscrowFunding } from "@oxide/oxide-client/withdraw_escrows/escrow_withdrawal.js"
import type { Address, Hex, PublicClient } from "viem"
import { deriveCctpEscrowRecoverySalt, type FieldLike } from "../../../oxide/oxideAccountKeys"
import type { WithdrawalRecord } from "../bridge/types"

/** Fast Transfer: Circle attests after a few L1 blocks rather than after finality, for a slightly higher fee. */
export const PERPS_FUNDING_FINALITY = CctpFinality.Fast

/** The deployment contracts a funding reads and pays. */
export interface PerpsFundingDeployment {
  portal: Address
  dai: Address
  plainWithdrawalExecutor: Address
  cctpBridgeEscrowFactory: Address
  operationExecutor: Address
  withdrawalSubsidy: Address
}

/** The far side of the route. Production asks Hyperliquid and Circle; the sandbox has neither. */
export interface PerpsFundingFarSide {
  /** The HyperCore destination of `account`, with the activation fee a new account pays. */
  destination(account: Address): Promise<CctpBridgeDestination>
  /** Circle's fees for a burn from Ethereum to `destination`. */
  fees(destination: CctpBridgeDestination): Promise<CctpFee[]>
}

/** Hyperliquid's account check and Circle's fee API, for a network where both exist. */
export function hyperliquidFarSide(hyperliquidBaseUrl: string): PerpsFundingFarSide {
  return {
    destination: (account) =>
      hyperCoreDestination(EthAddress.fromString(account), { baseUrl: hyperliquidBaseUrl }),
    fees: (destination) => fetchCctpFees(destination),
  }
}

/** A priced funding. DAI amounts have 18 decimals, USDC amounts 6. */
export interface PerpsFundingQuote {
  /** The Hyperliquid account the burn credits. */
  account: Address
  /** DAI the burn takes from the balance. */
  amount: bigint
  /** The plain withdrawal executor's fee. */
  withdrawalFee: bigint
  /** DAI the release pays its relayer. */
  releaseTip: bigint
  /** DAI the escrow pays whoever runs it. */
  escrowTip: bigint
  destination: CctpBridgeDestination
  /** USDC Circle may keep: its protocol fee, forwarding fee and the HyperCore deposit fee. */
  maxFee: bigint
  /** USDC the account receives at least, at the swap floor, after every fee. */
  minReceived: bigint
}

export async function quotePerpsFunding(
  deps: {
    l1: Pick<
      PublicClient,
      "readContract" | "getBlock" | "estimateMaxPriorityFeePerGas" | "simulateBlocks"
    >
    deployment: PerpsFundingDeployment
    farSide: PerpsFundingFarSide
  },
  args: { account: Address; amount: bigint },
): Promise<PerpsFundingQuote> {
  const { l1, deployment, farSide } = deps
  const executor = EthAddress.fromString(deployment.plainWithdrawalExecutor)
  const [withdrawalFee, destination] = await Promise.all([
    readPlainWithdrawalFee(l1, executor),
    farSide.destination(args.account),
  ])
  const funding = {
    amount: args.amount,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    proverTip: 0n,
    plainWithdrawalExecutor: { address: executor, fee: withdrawalFee },
  }
  const [escrowTip, fees] = await Promise.all([
    quoteCctpEscrowTip(l1, deployment, {
      route: destination.route,
      destinationDomain: destination.domain,
      recipient: args.account,
      minFinalityThreshold: PERPS_FUNDING_FINALITY,
      escrowFunding: checkedEscrowFunding({ ...funding, relayerTip: 0n }),
      sender: args.account,
    }),
    farSide.fees(destination),
  ])
  const { maxFee, minReceived } = quoteCctpBridge(
    {
      ...funding,
      relayerTip: escrowTip.relayerTip,
      destination,
      minFinalityThreshold: PERPS_FUNDING_FINALITY,
    },
    fees,
  )
  return {
    account: args.account,
    amount: args.amount,
    withdrawalFee,
    releaseTip: WITHDRAW_RELAYER_TIP,
    escrowTip: escrowTip.relayerTip,
    destination,
    maxFee,
    minReceived,
  }
}

/** The Broadcaster binding the escrow builder takes; the sdk registers one for an address. */
export type PerpsBroadcaster = Parameters<typeof buildCctpBridgeOnWithdraw>[0]["broadcaster"]

export interface PerpsFundingBuild {
  escrow: Address
  /** What the burn's sdk options carry, so the burn tx broadcasts the escrow's run. */
  escrowOptions: NonNullable<WithdrawalOptions["escrow"]>
  /** What the burn's record keeps, so the escrow can be run or recovered. */
  cctpBridge: NonNullable<WithdrawalRecord["cctpBridge"]>
}

/**
 * The burn into a counterfactual CCTP escrow for a quoted funding. The recovery salt comes from the master secret
 * and a fresh nonce, so a wallet restored from its secret can still recover DAI the escrow never bridged.
 */
export function buildPerpsFunding(
  deps: {
    broadcaster: PerpsBroadcaster
    deployment: PerpsFundingDeployment
    masterSecret: FieldLike
    from: AztecAddress
    /** The L1 account whose signature recovers the escrow: this wallet's OxideAccount. */
    recoveryAccount: Address
  },
  quote: PerpsFundingQuote,
): PerpsFundingBuild {
  const { deployment } = deps
  const nonce = Fr.random().toString() as Hex
  const built = buildCctpBridgeOnWithdraw({
    broadcaster: deps.broadcaster,
    dai: EthAddress.fromString(deployment.dai),
    from: deps.from,
    plainWithdrawalExecutor: {
      address: EthAddress.fromString(deployment.plainWithdrawalExecutor),
      fee: quote.withdrawalFee,
    },
    amount: quote.amount,
    withdrawalRelayerTip: quote.releaseTip,
    proverTip: 0n,
    recoveryAccount: EthAddress.fromString(deps.recoveryAccount),
    relayerTip: quote.escrowTip,
    portal: EthAddress.fromString(deployment.portal),
    nonce,
    recoverySalt: deriveCctpEscrowRecoverySalt(deps.masterSecret, nonce),
    cctpBridgeEscrowFactory: EthAddress.fromString(deployment.cctpBridgeEscrowFactory),
    destination: quote.destination,
    recipient: EthAddress.fromString(quote.account),
    minFinalityThreshold: PERPS_FUNDING_FINALITY,
    maxFee: quote.maxFee,
  })
  if (built.operation.kind !== "withdraw") throw new Error("The CCTP escrow built no withdrawal")
  if (built.escrowArgs.route !== CctpBridgeRoute.HyperCoreSpot) {
    throw new Error("A Hyperliquid funding must credit HyperCore")
  }
  const { escrowArgs } = built
  return {
    escrow: built.escrow.toString() as Address,
    escrowOptions: {
      escrow: built.escrow,
      userPayload: built.operation.userPayload,
      l1Operation: built.l1Operation,
      cctp: { ...escrowArgs, factory: deployment.cctpBridgeEscrowFactory },
      withdrawalFee: quote.withdrawalFee,
    },
    cctpBridge: {
      route: escrowArgs.route,
      destinationDomain: escrowArgs.destinationDomain,
      recipient: escrowArgs.recipient,
      minFinalityThreshold: escrowArgs.minFinalityThreshold,
      maxFee: escrowArgs.maxFee.toString(),
      factory: deployment.cctpBridgeEscrowFactory,
      recoveryCommitment: escrowArgs.recoveryCommitment,
      relayerTip: escrowArgs.relayerTip.toString(),
      nonce: escrowArgs.nonce,
    },
  }
}
