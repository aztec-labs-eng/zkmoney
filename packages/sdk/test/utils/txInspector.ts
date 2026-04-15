/**
 * Transaction inspection utility for benchmarking.
 * Extracts on-chain and off-chain effects from a sent transaction.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { TxHash } from "@aztec/stdlib/tx"

export interface TxInspection {
  txHash: string
  transactionFee: bigint
  nullifierCount: number
  noteHashCount: number
  l2ToL1MsgCount: number
  publicDataWriteCount: number
  privateLogCount: number
  publicLogCount: number
  contractClassLogCount: number
}

export async function inspectTransaction(
  txHash: TxHash,
  node: { getTxEffect(txHash: any): Promise<any> },
): Promise<TxInspection> {
  const txEffect = await node.getTxEffect(txHash)
  if (!txEffect) {
    throw new Error(`No tx effect found for ${txHash.toString()}`)
  }

  const data = txEffect.data

  return {
    txHash: txHash.toString(),
    transactionFee: data.transactionFee.toBigInt(),
    nullifierCount: data.nullifiers.filter((n: Fr) => !n.isZero()).length,
    noteHashCount: data.noteHashes.filter((n: Fr) => !n.isZero()).length,
    l2ToL1MsgCount: data.l2ToL1Msgs.filter((n: Fr) => !n.isZero()).length,
    publicDataWriteCount: data.publicDataWrites.length,
    privateLogCount: data.privateLogs.length,
    publicLogCount: data.publicLogs.length,
    contractClassLogCount: data.contractClassLogs.length,
  }
}
