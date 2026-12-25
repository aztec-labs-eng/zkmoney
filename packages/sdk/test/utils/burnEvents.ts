/**
 * A burn as the chain and its owner's PXE hold it: the tx effect that attests each withdrawal, and
 * the recovery events that carry their terms. Oxide's own codecs write both.
 */
import { PRIVATE_LOG_SIZE_IN_FIELDS } from "@aztec-labs/constants"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { PrivateLog } from "@aztec-labs/stdlib/logs"
import { TxEffect, TxHash } from "@aztec-labs/stdlib/tx"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { computeSiloedWithdrawalMessageHashesTag } from "@oxide/oxide-lib/da_extractors.js"
import { computeWithdrawMessageHash } from "@oxide/oxide-lib/hash.js"
import { ZERO_K1_NOTE_SIGNATURE } from "@oxide/oxide-lib/types.js"
import {
  toOutboxWithdrawal,
  type WithdrawalFinalizationData,
} from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { chunkRecoveryData } from "@oxide/oxide-lib/withdrawal_recovery_data.js"
import type { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"

export const TX = TxHash.fromField(new Fr(7n))
export const BURN = TX.toString()
export const PORTAL = {
  l1Portal: EthAddress.fromNumber(0xb0),
  l1ChainId: 31337n,
  l2Token: AztecAddress.fromNumberUnsafe(3),
  teeRegistry: EthAddress.fromNumber(0xb1),
  rollupVersion: 7n,
}

/** Withdrawals of `amounts`, each with the randomness that sets it apart from an equal one. */
export const withdrawalsOf = (amounts: bigint[]): WithdrawalFinalizationData[] =>
  amounts.map((amount, i) => ({
    executor: EthAddress.fromNumber(0xe0),
    amount,
    proverTip: 0n,
    randomness: new Fr(i + 1),
    withdrawalSignature: ZERO_K1_NOTE_SIGNATURE,
    userPayload: encodePlainWithdrawalPayload({
      recipient: EthAddress.fromNumber(0xa1),
      relayerTip: 2n,
    }),
  }))

export const messageHashOf = (withdrawal: WithdrawalFinalizationData) =>
  computeWithdrawMessageHash(PORTAL, toOutboxWithdrawal(withdrawal))

/** The indexed effect of a tx that attests and sends `withdrawals`. */
export async function effectOf(withdrawals: WithdrawalFinalizationData[]) {
  const hashes = withdrawals.map(messageHashOf)
  const fields = Array.from({ length: PRIVATE_LOG_SIZE_IN_FIELDS }, () => Fr.ZERO)
  fields[0] = await computeSiloedWithdrawalMessageHashesTag(PORTAL.l2Token)
  hashes.forEach((hash, i) => (fields[i + 1] = hash))
  const data = TxEffect.empty()
  data.privateLogs = [new PrivateLog(fields as PrivateLog["fields"], hashes.length + 1)]
  data.l2ToL1Msgs = hashes
  return { data }
}

/** The recovery events of `withdrawals`, in the order the token emits them. */
export const eventsOf = (
  withdrawals: WithdrawalFinalizationData[],
  memo = Buffer.alloc(0),
  txHash = TX,
) =>
  withdrawals
    .flatMap((finalizationData) => chunkRecoveryData({ finalizationData, memo }))
    .map((chunk) => ({
      event: { fields: chunk.map((f) => f.toBigInt()) },
      metadata: { txHash },
    }))

export type Chain = {
  events: ReturnType<typeof eventsOf>
  effect: (txHash: TxHash) => Promise<unknown>
  receipt?: (txHash: TxHash) => Promise<unknown>
}

/** A wallet whose PXE holds `chain.events`, over a node that answers `chain.effect` and `chain.receipt`. */
export const walletOn = (chain: Chain) =>
  ({
    getPrivateEvents: async (_event: unknown, { txHash }: { txHash?: TxHash }) =>
      chain.events.filter(({ metadata }) => !txHash || metadata.txHash.equals(txHash)),
    node: {
      getTxEffect: chain.effect,
      getTxReceipt: chain.receipt ?? (async () => ({ blockNumber: 3 })),
    },
  } as unknown as ObsidionWallet)
