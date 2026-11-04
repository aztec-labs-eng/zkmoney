// A move ends in one portal deposit, which the route makes to its recipient commitment.
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import type { Hex, PublicClient } from "viem"
import type { VaultRouteDeployment } from "./vaultDeployment.js"
import { vaultMoveEnds, type VaultMoveDirection } from "./vaultRoute.js"

export interface VaultMoveDeposit {
  /** What the account claims at the destination, in its token's base units. */
  amount: bigint
  inboxIndex: bigint
  /** The L1→L2 message the claim consumes. */
  messageKey: Hex
  /** The release that ran the route. */
  txHash: Hex
  blockNumber: bigint
}

/** The deposit the move's route made, once its release has run. */
export async function findVaultMoveDeposit(
  client: Pick<PublicClient, "getContractEvents">,
  deployment: VaultRouteDeployment,
  args: { direction: VaultMoveDirection; recipientCommitment: Hex; fromBlock: bigint },
): Promise<VaultMoveDeposit | undefined> {
  const [log] = await client.getContractEvents({
    address: vaultMoveEnds(deployment, args.direction).destination.portal,
    abi: OxidePortalAbi,
    eventName: "Deposit",
    args: { recipientCommitment: args.recipientCommitment },
    fromBlock: args.fromBlock,
  })
  if (!log) return undefined
  const { amount, index, key } = log.args
  if (amount === undefined || index === undefined || !key) {
    throw new Error(`The deposit in ${log.transactionHash} has no amount, index or key`)
  }
  return {
    amount,
    inboxIndex: index,
    messageKey: key,
    txHash: log.transactionHash,
    blockNumber: log.blockNumber,
  }
}
