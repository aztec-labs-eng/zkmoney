// A move ends in one portal deposit, which the route makes to its recipient commitment.
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { WalletError } from "@obsidion/core/errors"
import type { Hex, PublicClient } from "viem"
import type { HoldingDeployment } from "./holdingDeployment.js"
import { moveEnds } from "./moveRoute.js"
import type { MoveDirection } from "./moveRoute.js"

export interface MoveDeposit {
  /** What the account claims at the destination, in its token's base units. */
  amount: bigint
  inboxIndex: bigint
  /** The L1→L2 message the claim consumes. */
  messageKey: Hex
  /** The release that ran the route. */
  txHash: Hex
  blockNumber: bigint
}

/** The deposit the move's route made, once its release has run, in `fromBlock..toBlock`. */
export async function findMoveDeposit(
  client: Pick<PublicClient, "getContractEvents">,
  deployment: Pick<HoldingDeployment, "base" | "held">,
  args: { direction: MoveDirection; recipientCommitment: Hex; fromBlock: bigint; toBlock?: bigint },
): Promise<MoveDeposit | undefined> {
  const [log] = await client.getContractEvents({
    address: moveEnds(deployment, args.direction).destination.portal,
    abi: OxidePortalAbi,
    eventName: "Deposit",
    args: { recipientCommitment: args.recipientCommitment },
    fromBlock: args.fromBlock,
    ...(args.toBlock === undefined ? {} : { toBlock: args.toBlock }),
  })
  if (!log) return undefined
  const { amount, index, key } = log.args
  if (amount === undefined || index === undefined || !key) {
    throw new WalletError(
      "invariant",
      `the deposit in ${log.transactionHash} has no amount, index or key`,
    )
  }
  return {
    amount,
    inboxIndex: index,
    messageKey: key,
    txHash: log.transactionHash,
    blockNumber: log.blockNumber,
  }
}
