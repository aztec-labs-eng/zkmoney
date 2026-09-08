/**
 * Chain-native source of the wallet's own `Withdraw` events: reads the account-scoped private
 * events of the oxide token and decodes their `meta`. Consumed by front-core's
 * `WithdrawEventScanner`, which rebuilds `WithdrawalRecord`s a fresh PXE has no local copy of.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { OxideTokenContract, type Withdraw as WithdrawEvent } from "@obsidion/contracts"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { pxeAnchorBlock } from "./transferEventSource.js"
import { decodeWithdrawMeta, type WithdrawMeta } from "./withdrawMeta.js"

/** One decoded `Withdraw` event the scanned account emitted. */
export interface ScannedWithdrawEvent {
  txHash: string
  from: string
  /** The burn's L1 recipient: the user's address, or the swap escrow. */
  l1Recipient: string
  /** Raw base-unit amount burned, tips included. */
  amount: string
  blockNumber: number
  meta: WithdrawMeta
}

export interface WithdrawEventSource {
  headBlock(): Promise<number>
  /** Events in `[fromBlock, toBlockExclusive)` scoped to the account. */
  listOwn(fromBlock: number, toBlockExclusive: number): Promise<ScannedWithdrawEvent[]>
  /** Block timestamp (ms); `undefined` falls back to the scan time. */
  blockTimestampMs?(blockNumber: number): Promise<number | undefined>
  /** PXE's synced block; see `TransferEventSource.anchorBlock`. */
  anchorBlock?(): Promise<number>
}

export function createWithdrawEventSource(deps: {
  wallet: ObsidionWallet
  tokenAddress: string
  accountAddress: string
}): WithdrawEventSource {
  const contractAddress = AztecAddress.fromStringUnsafe(deps.tokenAddress)
  const scope = AztecAddress.fromStringUnsafe(deps.accountAddress)
  return {
    headBlock: async () => Number(await deps.wallet.node.getBlockNumber()),
    async listOwn(fromBlock, toBlockExclusive) {
      const events = await deps.wallet.getPrivateEvents<WithdrawEvent>(
        OxideTokenContract.events.Withdraw,
        {
          contractAddress,
          fromBlock: BlockNumber(fromBlock),
          toBlock: BlockNumber(toBlockExclusive),
          scopes: [scope],
        },
      )
      return events.map(
        ({ event, metadata }): ScannedWithdrawEvent => ({
          txHash: metadata.txHash.toString(),
          from: event.from.toString(),
          l1Recipient: event.l1_recipient.toString(),
          amount: BigInt(event.amount).toString(),
          blockNumber: Number(metadata.l2BlockNumber),
          meta: decodeWithdrawMeta(event.meta),
        }),
      )
    },
    anchorBlock: () => pxeAnchorBlock(deps.wallet),
    async blockTimestampMs(blockNumber) {
      try {
        const block = await deps.wallet.node.getBlockData(BlockNumber(blockNumber))
        const ts = block?.header.globalVariables.timestamp
        return ts === undefined ? undefined : Number(ts) * 1000
      } catch {
        return undefined
      }
    },
  }
}
