/**
 * Chain-native source of the wallet's own withdrawals: the recovery events the oxide token delivers to the account,
 * one group per burn, each verified against its tx. `ObsidionWallet.getPrivateEvents` syncs PXE first, so a fresh
 * device sees its whole history once the sync reaches it. Consumed by front-core's `rebuildWithdrawals`.
 */

import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { recoverWithdrawals } from "@oxide/oxide-client/withdrawal_recovery.js"
import { decodePlainWithdrawalPayload } from "@oxide/oxide-lib/plain_withdrawal_executor.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import { getAddress, type Address } from "viem"
import { OxideTokenContract } from "@obsidion/contracts"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"

/** One recovered withdrawal of the scanned account, through the deployment's plain withdrawal executor. */
export interface ScannedWithdrawEvent {
  txHash: string
  blockNumber: number
  /** The L1 address the executor pays: the recipient, or the escrow of a swap or a Sky move. */
  l1Recipient: Address
  /** Raw base-unit amount the burn removed. */
  amount: bigint
  proverTip: bigint
  relayerTip: bigint
}

export interface WithdrawEventSource {
  headBlock(): Promise<number>
  /** Withdrawals in `[fromBlock, toBlockExclusive)` scoped to the account. */
  listWithdrawals(fromBlock: number, toBlockExclusive: number): Promise<ScannedWithdrawEvent[]>
  /** Block timestamp (ms); `undefined` when the block cannot be read. */
  blockTimestampMs(blockNumber: number): Promise<number | undefined>
}

export function createWithdrawEventSource(deps: {
  wallet: ObsidionWallet
  portal: PortalDomain
  accountAddress: string
  plainWithdrawalExecutor: string
}): WithdrawEventSource {
  const owner = AztecAddress.fromStringUnsafe(deps.accountAddress)
  const executor = EthAddress.fromString(deps.plainWithdrawalExecutor)
  const node = deps.wallet.node
  return {
    headBlock: async () => Number(await node.getBlockNumber()),
    async listWithdrawals(fromBlock, toBlockExclusive) {
      // A burn whose recovery data does not verify is not the wallet's to show.
      const { withdrawals } = await recoverWithdrawals({
        wallet: deps.wallet,
        chain: node,
        portal: deps.portal,
        owner,
        recoveryEventMetadata: OxideTokenContract.events.WithdrawalRecoveryChunk,
        filter: { fromBlock: BlockNumber(fromBlock), toBlock: BlockNumber(toBlockExclusive) },
      })
      const scanned: ScannedWithdrawEvent[] = []
      for (const { txHash, finalizationData } of withdrawals) {
        if (!finalizationData.executor.equals(executor)) continue
        const { blockNumber } = await node.getTxReceipt(txHash)
        if (blockNumber === undefined) continue
        const { recipient, relayerTip } = decodePlainWithdrawalPayload(finalizationData.userPayload)
        scanned.push({
          txHash: txHash.toString(),
          blockNumber: Number(blockNumber),
          l1Recipient: getAddress(recipient.toString()),
          amount: finalizationData.amount,
          proverTip: finalizationData.proverTip,
          relayerTip,
        })
      }
      return scanned
    },
    async blockTimestampMs(blockNumber) {
      try {
        const block = await node.getBlockData(BlockNumber(blockNumber))
        const ts = block?.header.globalVariables.timestamp
        return ts === undefined ? undefined : Number(ts) * 1000
      } catch {
        return undefined
      }
    },
  }
}
