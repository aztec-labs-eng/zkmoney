/**
 * `TransferEventSource` over the wallet's PXE: reads the account-scoped `Transfer` events of the
 * asserted token and decodes their `meta`. `ObsidionWallet.getPrivateEvents` syncs PXE first, so
 * each scan is also the note-discovery trigger.
 */

import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { BlockNumber } from "@aztec/foundation/branded-types"
import { AssertedTokenContract, decodeTransferMeta, type ObsidionWallet } from "@obsidion/sdk"
import type { ScannedTransferEvent, TransferEventSource } from "./TransferEventScanner"

type TransferEvent = {
  from: { toString(): string }
  to: { toString(): string }
  amount: bigint | number
  meta: unknown[]
}

export function createTransferEventSource(deps: {
  wallet: ObsidionWallet
  tokenAddress: string
  accountAddress: string
}): TransferEventSource {
  const contractAddress = AztecAddress.fromStringUnsafe(deps.tokenAddress)
  const scope = AztecAddress.fromStringUnsafe(deps.accountAddress)
  return {
    headBlock: async () => Number(await deps.wallet.node.getBlockNumber()),
    async listIncoming(fromBlock, toBlockExclusive) {
      const events = await deps.wallet.getPrivateEvents<TransferEvent>(
        AssertedTokenContract.events.Transfer,
        {
          contractAddress,
          fromBlock: BlockNumber(fromBlock),
          toBlock: BlockNumber(toBlockExclusive),
          scopes: [scope],
        },
      )
      return events.map(({ event, metadata }): ScannedTransferEvent => ({
        txHash: metadata.txHash.toString(),
        from: event.from.toString(),
        to: event.to.toString(),
        amount: BigInt(event.amount).toString(),
        blockNumber: Number(metadata.l2BlockNumber),
        ...decodeTransferMeta(event.meta as never),
      }))
    },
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
