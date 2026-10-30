/**
 * Settings recovery for a previous version's deposit address whose sweep is stuck in its frozen
 * portal: the refund proof for that address's deposits alone, paid to an Ethereum address the user
 * picks. The user's L1 wallet submits it and pays the gas.
 */
import { erc20Abi, toHex, type Address, type Hex } from "viem"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import {
  deploymentScanRange,
  scanSweptDeposits,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import type { FrozenRefundCandidate } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import {
  noteOldVersionWithdrawn,
  openOldVersionExit,
  withdrawableSources,
  type WithdrawableSource,
} from "../migration/oldVersionWithdraw"
import type { L1ExitChannel } from "./sipaRecovery"

/** One deposit address's sweeps that a frozen old version's portal still holds. */
export interface FrozenDeposit {
  source: WithdrawableSource
  /** Inbox leaf indexes of the address's sweeps, decimal. */
  leafIndexes: string[]
  amount: bigint
  symbol: string
  decimals: number
}

/** `record`'s sweeps into a frozen old version's portal, or null when no such portal holds any. */
export async function findFrozenDeposit(record: SIPADepositRecord): Promise<FrozenDeposit | null> {
  const publicClient = l1PublicClient(getConfig())
  const head = await publicClient.getBlockNumber({ cacheTime: 0 })
  // A Savings source refunds Savings moves, never a deposit address's sweeps.
  for (const source of withdrawableSources().filter((s) => !s.savings)) {
    const { source: tuple } = source
    const range = await deploymentScanRange(publicClient, tuple, head)
    const { descriptors } = await scanSweptDeposits(
      {
        publicClient,
        portal: tuple.portal as Address,
        token: tuple.token as Address,
        fromBlock: range.fromBlock,
        head: range.toBlock,
      },
      [
        {
          sipaAddress: record.sipaAddress,
          recipientL2Address: record.recipientL2Address,
          messageSecret: record.messageSecret,
          recipientCommitment: record.recipientHash,
        },
      ],
    )
    if (!descriptors.length) continue
    const token = { address: bridgeUnderlying(tuple) as Address, abi: erc20Abi } as const
    const [symbol, decimals] = await Promise.all([
      publicClient.readContract({ ...token, functionName: "symbol" }),
      publicClient.readContract({ ...token, functionName: "decimals" }),
    ])
    return {
      source,
      leafIndexes: descriptors.map((d) => d.messageLeafIndex),
      amount: descriptors.reduce((sum, d) => sum + BigInt(d.amount), 0n),
      symbol,
      decimals,
    }
  }
  return null
}

/** The deposit refunds among `candidates` that name one of `leafIndexes`. */
export const pickFrozenDeposits = (
  candidates: readonly FrozenRefundCandidate[],
  leafIndexes: readonly string[],
) =>
  candidates.filter(
    (c) =>
      (c.kind === "frozen-deposit" || c.kind === "unprocessed-deposit") &&
      c.leafIndex !== undefined &&
      leafIndexes.includes(c.leafIndex),
  )

/** Refunds `found` to `recipient`, one deposit per transaction. Resolves to the L1 tx hashes. */
export async function refundFrozenDeposit(
  found: FrozenDeposit,
  recipient: Address,
  channel: L1ExitChannel,
): Promise<Hex[]> {
  const exit = await openOldVersionExit(found.source, channel.target)
  const hashes: Hex[] = []
  try {
    return await exit.lock(async () => {
      const { candidates } = await exit.runtime.candidates({ fresh: true })
      const picked = pickFrozenDeposits(candidates, found.leafIndexes)
      if (!picked.length)
        throw new Error("This deposit has nothing left to refund. It may already be refunded.")
      for (const deposit of picked) {
        const { operation } = await exit.runtime.build(
          { kind: deposit.kind, ids: [deposit.id] },
          recipient,
          0n,
        )
        const hash = await channel.sendTransaction(
          operation.target.toString() as Address,
          toHex(operation.calldata),
        )
        if (!(await channel.waitForReceipt(hash)))
          throw new Error(`Refund transaction ${hash} reverted, so it moved nothing. Try again.`)
        hashes.push(hash)
      }
      return hashes
    })
  } finally {
    // The old version holds less now: Home and Withdraw read it again.
    if (hashes.length) noteOldVersionWithdrawn()
  }
}
