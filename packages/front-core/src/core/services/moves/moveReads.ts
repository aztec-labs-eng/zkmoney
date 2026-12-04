// The L1 reads every rail's port makes the same way: a move's release and the deposits a tx made on
// its portals, a token's figures, and the L1 clock.
import { isWithdrawalSpent, readPortalDeposits, readWithdrawalRelease } from "@obsidion/sdk"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import { erc20Abi } from "viem"
import type { Address, Hex, PublicClient } from "viem"
import type { L1Log, MoveDirection } from "../../../engine/moves/moveTransition"
import { findBlockAtTime } from "../../../oxide/deploymentScanRange"
import type { FoundDeposit, MoveRoute, MoveRoutes, RouteHolding } from "./types"

export type MoveReadsL1 = Pick<
  PublicClient,
  "getBlock" | "getBlockNumber" | "getContractEvents" | "readContract"
>

/** The portal a move in `direction` burns from, and the one its route deposits into. */
export const movePortals = (route: MoveRoute, direction: MoveDirection) =>
  direction === "in"
    ? { source: route.base.portal, destination: route.held.portal }
    : { source: route.held.portal, destination: route.base.portal }

/**
 * The last deposit to `recipientCommitment` on `portal` that `at`'s tx logged before `at`, and
 * after the log at `after` when given, with its log index and its block's time: the route's own,
 * which its rail places in its run.
 */
export async function depositBefore(
  l1: MoveReadsL1,
  portal: Address,
  recipientCommitment: Hex,
  at: L1Log,
  signal?: AbortSignal,
  after = -1,
): Promise<{ logIndex: number; found: FoundDeposit } | undefined> {
  signal?.throwIfAborted()
  const { txHash, blockNumber } = at
  const logs = await readPortalDeposits(
    l1,
    [portal],
    [recipientCommitment],
    blockNumber,
    blockNumber,
  )
  signal?.throwIfAborted()
  const made = logs
    .filter((log) => log.txHash === txHash && log.logIndex > after && log.logIndex < at.logIndex)
    .at(-1)
  if (!made) return undefined
  const { timestamp } = await l1.getBlock({ blockNumber })
  signal?.throwIfAborted()
  return {
    logIndex: made.logIndex,
    found: {
      deposit: {
        inboxIndex: made.index,
        amount: made.amount,
        messageKey: made.key,
        at: Number(timestamp) * 1000,
      },
      txHash,
      blockNumber,
    },
  }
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
