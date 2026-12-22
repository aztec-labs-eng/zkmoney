import { isHash, type Hex } from "viem"
import { WalletError, type ErrorCode, type Failure } from "../errors"
import {
  WITHDRAWAL_RECORD_VERSION,
  WITHDRAWAL_TERMINAL_PHASES,
  type WithdrawalPhase,
  type WithdrawalRecord,
} from "../../core/services/bridge/types"

export interface BurnExecutor {
  executor: Hex
  withdrawalFee: bigint
}

export type WithdrawalPatch = Partial<WithdrawalRecord> & Pick<WithdrawalRecord, "phase">

export type WithdrawalEvent =
  | { type: "patch"; fields: WithdrawalPatch }
  | {
      type: "mined"
      l2TxHash: string
      blockNumber: number
      rawAmount?: string
      relayerTip?: string
    }
  | { type: "unspent"; reorgEpoch?: number }
  | { type: "demoted"; droppedBurn?: boolean }
  | { type: "revived" }
  | { type: "burnDropped"; at: number | undefined }
  | { type: "interrupted" }
  | { type: "executorMigrated"; burn?: BurnExecutor }

const RELEASED_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "swapping",
  "bridging",
  "recoverable",
  "recovered",
  "done",
])

const SETTLED_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>(["done", "recovered"])

export function isDemotable(phase: WithdrawalPhase): boolean {
  return !RELEASED_PHASES.has(phase) && phase !== "failed" && phase !== "submitting"
}

function stampTerminal(record: WithdrawalRecord, now: number): WithdrawalRecord {
  return WITHDRAWAL_TERMINAL_PHASES.has(record.phase) && !record.endTime
    ? { ...record, endTime: now }
    : record
}

export function withdrawalTransition(
  record: WithdrawalRecord,
  event: WithdrawalEvent,
  now: number,
): WithdrawalRecord | undefined {
  const epoch = record.reorgEpoch ?? 0
  switch (event.type) {
    case "patch":
      if (epoch > 0 && (event.fields.reorgEpoch ?? 0) !== epoch) return undefined
      if (SETTLED_PHASES.has(record.phase) && event.fields.phase !== record.phase) return undefined
      return stampTerminal({ ...record, ...event.fields, localId: record.localId }, now)
    case "mined":
      if (!isHash(event.l2TxHash))
        throw new WalletError(
          "invariant",
          `withdrawal: l2TxHash is not a 32-byte hex hash (${event.l2TxHash})`,
        )
      return {
        ...record,
        l2TxHash: event.l2TxHash,
        blockNumber: event.blockNumber,
        rawAmount: event.rawAmount ?? record.rawAmount,
        relayerTip: event.relayerTip ?? record.relayerTip,
        phase: "l2_mined",
        minedAt: record.minedAt ?? now,
      }
    case "unspent":
      if (epoch > 0 && (event.reorgEpoch ?? 0) !== epoch) return undefined
      if (record.phase !== "finalizing_l1" || record.unspentAt !== undefined) return undefined
      return { ...record, unspentAt: now }
    case "demoted":
      if (!isDemotable(record.phase)) return undefined
      return event.droppedBurn
        ? {
            ...record,
            phase: "failed",
            reorgEpoch: epoch + 1,
            endTime: now,
            droppedBurn: true,
            burnDroppedAt: undefined,
            failure: { code: "withdrawal.reorged" },
            finalizeTxHash: undefined,
            unspentAt: undefined,
          }
        : {
            ...record,
            phase: record.phase === "finalizing_l1" ? "awaiting_proven" : "l2_mined",
            reorgEpoch: epoch + 1,
            endTime: undefined,
            burnDroppedAt: undefined,
            phaseEnteredAt: now,
            finalizeTxHash: undefined,
            unspentAt: undefined,
          }
    case "revived":
      if (record.phase !== "failed" || !record.droppedBurn) return undefined
      return {
        ...record,
        phase: "l2_mined",
        reorgEpoch: epoch + 1,
        revivedFrom: epoch,
        revivedAt: now,
        phaseEnteredAt: now,
        endTime: undefined,
        failure: undefined,
        droppedBurn: undefined,
        burnDroppedAt: undefined,
        unspentAt: undefined,
      }
    case "burnDropped": {
      const recorded = record.burnDroppedAt !== undefined
      if (event.at === undefined)
        return recorded ? { ...record, burnDroppedAt: undefined } : undefined
      if (recorded || !isDemotable(record.phase)) return undefined
      return { ...record, burnDroppedAt: event.at }
    }
    case "interrupted":
      if (record.phase !== "submitting" || record.l2TxHash) return undefined
      return stampTerminal(
        { ...record, phase: "failed", failure: { code: "withdrawal.interrupted" } },
        now,
      )
    case "executorMigrated": {
      if ((record.version ?? 1) >= WITHDRAWAL_RECORD_VERSION) return undefined
      const { burn } = event
      const unstamped = record.deployment && !record.deployment.executor
      if (unstamped && !burn) return undefined
      return {
        ...record,
        version: WITHDRAWAL_RECORD_VERSION,
        ...(record.deployment && burn
          ? { deployment: { ...record.deployment, executor: burn.executor } }
          : {}),
        ...(burn && !record.withdrawalFee && burn.withdrawalFee > 0n
          ? { withdrawalFee: burn.withdrawalFee.toString() }
          : {}),
      }
    }
  }
}

const FAILURE_TEXTS: readonly (readonly [RegExp, ErrorCode])[] = [
  [/^This withdrawal was interrupted before it finished\./, "withdrawal.interrupted"],
  [/^Withdrawal transaction dropped in a reorg$/, "withdrawal.reorged"],
  [/^The withdrawal transaction was dropped or reverted\./, "withdrawal.dropped"],
  [/not the active zk\.money tab/i, "withdrawal.inactiveTab"],
  [/^This transaction was not sent\. Please try again later\.$/, "sponsorship.paused"],
  [/^This transaction was not sent\. Aztec network fees are too high/, "sponsorship.feesTooHigh"],
  [
    /^This transaction was not sent: the account has no sponsored transactions left/,
    "sponsorship.allowanceExhausted",
  ],
]

export function withdrawalFailure(text: string): Failure {
  const code = FAILURE_TEXTS.find(([pattern]) => pattern.test(text))?.[1]
  if (code) return { code }
  return text === "Withdrawal failed"
    ? { code: "withdrawal.failed" }
    : { code: "withdrawal.failed", detail: text }
}
