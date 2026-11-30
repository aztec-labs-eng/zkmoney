// The L1 reads every rail's port makes the same way: a move's release, a tx's logs and the deposit
// among them, a token's figures, and the L1 clock.
import { isWithdrawalSpent, readWithdrawalRelease } from "@obsidion/sdk"
import { OxidePortalEventsAbi } from "@oxide/l1-contracts/events.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { erc20Abi, isAddressEqual, parseEventLogs, TransactionReceiptNotFoundError } from "viem"
import type { Address, Hex, Log, PublicClient } from "viem"
import { WalletError } from "../../../engine/errors"
import type { L1Log, MoveDirection } from "../../../engine/moves/moveTransition"
import { findBlockAtTime } from "../../../oxide/deploymentScanRange"
import type { FoundDeposit, MoveRoute, MoveRoutes, RouteHolding } from "./types"

export type MoveReadsL1 = Pick<
  PublicClient,
  "getBlock" | "getBlockNumber" | "getContractEvents" | "getTransactionReceipt" | "readContract"
>

/** The portal a move in `direction` burns from, and the one its route deposits into. */
export const movePortals = (route: MoveRoute, direction: MoveDirection) =>
  direction === "in"
    ? { source: route.base.portal, destination: route.held.portal }
    : { source: route.held.portal, destination: route.base.portal }

/** A log as a mined tx's receipt holds it. */
export type TxLog = Log<bigint, number, false>

/**
 * `at`'s tx's logs, in log order. A node without its receipt, or that puts it in another block
 * after a reorg, has it read again on a later pass.
 */
export async function txLogs(l1: MoveReadsL1, at: L1Log): Promise<TxLog[]> {
  const receipt = await l1.getTransactionReceipt({ hash: at.txHash }).catch((error: unknown) => {
    if (error instanceof TransactionReceiptNotFoundError) return undefined
    throw error
  })
  if (receipt?.blockNumber !== at.blockNumber) {
    throw new WalletError("move.routeUnread", `no receipt of ${at.txHash} in ${at.blockNumber}`)
  }
  return receipt.logs
}

/** The last of `logs` that deposits to `recipientCommitment` on `portal`, with its block's time. */
export async function lastDeposit(
  l1: MoveReadsL1,
  logs: TxLog[],
  portal: Address,
  recipientCommitment: Hex,
): Promise<(FoundDeposit & { logIndex: number }) | undefined> {
  const made = parseEventLogs({
    abi: OxidePortalEventsAbi,
    eventName: "Deposit",
    args: { recipientCommitment: recipientCommitment.toLowerCase() as Hex },
    logs,
  })
    .filter((log) => isAddressEqual(log.address, portal))
    .at(-1)
  if (!made) return undefined
  const { blockNumber, transactionHash: txHash, logIndex, args } = made
  const { timestamp } = await l1.getBlock({ blockNumber })
  const at = Number(timestamp) * 1000
  const deposit = { inboxIndex: args.index, amount: args.amount, messageKey: args.key, at }
  return { deposit, txHash, blockNumber, logIndex }
}

export function l1MoveReads(
  l1: MoveReadsL1,
): Pick<
  MoveRoutes<RouteHolding, MoveRoute>,
  "commitment" | "withdrawalSpent" | "release" | "token" | "head" | "blockAt"
> {
  return {
    commitment: async (secret, recipient) =>
      (await computeRecipientCommitment(secret, recipient)).toString() as Hex,

    withdrawalSpent: (route, direction, withdrawalId) =>
      isWithdrawalSpent(l1, movePortals(route, direction).source, withdrawalId),

    release: async (route, direction, withdrawalId, range) => {
      const { source } = movePortals(route, direction)
      const found = await readWithdrawalRelease(l1, source, withdrawalId, range.from, range.to)
      if (!found) return undefined
      const { timestamp } = await l1.getBlock({ blockNumber: found.blockNumber })
      return { ...found, at: Number(timestamp) * 1000 }
    },

    token: async (address: Address) => {
      const [symbol, decimals] = await Promise.all([
        l1.readContract({ address, abi: erc20Abi, functionName: "symbol" }),
        l1.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
      ])
      return { symbol, decimals }
    },

    head: () => l1.getBlockNumber(),

    blockAt: async (timeMs) => {
      const head = await l1.getBlockNumber()
      return (await findBlockAtTime(l1, Math.ceil(timeMs / 1000), head)) ?? head
    },
  }
}
