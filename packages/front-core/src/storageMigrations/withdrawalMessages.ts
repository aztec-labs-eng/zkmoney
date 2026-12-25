/**
 * Storage migration: a withdrawal stored without its `messages` reads as one of one message. One of
 * one message is stored with the older fields beside the list, so an older build still reads and
 * updates it after a rollback. Remove when no supported build older than the one that writes
 * `messages` remains and the rollup migration (ZKM-1625) reads no withdrawal stored by one.
 */
import type { WithdrawalRecord } from "../core/services/bridge/types"
import { decodeRecord, encodeRecord } from "../engine/store/persistentStore"
import {
  RELEASED_PHASES,
  withdrawalMessageFacts,
  withdrawalMessages,
  withMessageFacts,
  type WithdrawalMessage,
  type WithdrawalMessageFacts,
  type WithdrawalMessageFields,
} from "../engine/withdrawals/withdrawalMessage"

/** A withdrawal as any build stored it. */
export type StoredWithdrawal = Omit<WithdrawalRecord, keyof WithdrawalMessageFields> &
  WithdrawalMessageFacts &
  Partial<WithdrawalMessageFields>

/** A record without the older fields, and the facts of one message they hold. */
function splitFacts(stored: StoredWithdrawal) {
  const {
    withdrawalId,
    finalizationRequest,
    l1TxHash,
    releasedIn,
    receivedAmount,
    finalizeTxHash,
    ...rest
  } = stored
  const release = { l1TxHash, releasedIn, receivedAmount, finalizeTxHash }
  const facts: WithdrawalMessageFacts = { withdrawalId, finalizationRequest, ...release }
  return { rest, facts }
}

/**
 * The one read of a stored withdrawal. An older build changes only the older fields of a one-message
 * record and keeps the list it does not know, so those fields win. What it cannot say stays on the
 * message while its withdrawal ID does: a manual release still pending, or one that failed. It
 * follows only the first of several messages and settles the record on that one's release, so such a
 * record waits on L1 again. Where it took the burn back too, the releases the user sent are of a burn
 * that is no longer there. A `submitting` record's ID is on its message alone, as
 * {@link encodeWithdrawal} stores it.
 */
export function liftWithdrawal(stored: StoredWithdrawal): WithdrawalRecord {
  const { rest, facts } = splitFacts(stored)
  const { messages = [{ released: false }] } = rest
  const record = { ...rest, messages }
  if (messages.length === 1) {
    const held = record.phase === "submitting" ? messages[0].withdrawalId : undefined
    return withMessageFacts(record, { ...facts, withdrawalId: facts.withdrawalId ?? held })
  }
  const stale = staleReleases(record, facts)
  const known = stale ? { ...record, messages: unsent(messages, stale) } : record
  if (!RELEASED_PHASES.has(known.phase) || messages.every((m) => m.released)) return known
  const { endTime: _end, recoveryTxHash: _tx, recoveryTarget: _target, ...waiting } = known
  return { ...waiting, phase: "finalizing_l1" }
}

/**
 * Which releases the user sent an older build may have made stale: it demotes a burn of several and
 * leaves its list as it was. Before `finalizing_l1` it did, since the user sends a release only there,
 * and this build drops it as it demotes. Back there after a reorg, the withdrawal ID that build stores
 * beside the list says only that it has been here, and not whether the release was sent since. One
 * that `succeeded` would then hide the exit, so it goes; any other keeps the exit open, and stays.
 */
const staleReleases = (
  { phase, reorgEpoch }: Pick<WithdrawalRecord, "phase" | "reorgEpoch">,
  { withdrawalId }: WithdrawalMessageFacts,
): "all" | "succeeded" | undefined => {
  if (phase !== "finalizing_l1" && !RELEASED_PHASES.has(phase)) return "all"
  return withdrawalId !== undefined && reorgEpoch ? "succeeded" : undefined
}

/** The messages, without the `stale` releases the user sent for those L1 has not released. */
const unsent = (
  messages: readonly WithdrawalMessage[],
  stale: "all" | "succeeded",
): readonly WithdrawalMessage[] =>
  messages.map((m) =>
    m.released || !m.manualRelease || (stale === "succeeded" && m.manualRelease.state !== stale)
      ? m
      : { ...m, manualRelease: undefined },
  )

/** The store's `decode`. */
export const decodeWithdrawal = (raw: string): WithdrawalRecord =>
  liftWithdrawal(decodeRecord(raw) as StoredWithdrawal)

/**
 * The store's `encode`. An older build cannot read a record of several messages, so that one is
 * stored without the older fields. It moves a `submitting` record on only while that one names no
 * ID, which it then reads from the burn, so there the older fields leave the ID out.
 */
export function encodeWithdrawal(record: WithdrawalRecord): string {
  const { rest } = splitFacts(record)
  const messages = withdrawalMessages(record)
  if (messages.length !== 1) return encodeRecord(rest)
  const facts = withdrawalMessageFacts(record)
  const withdrawalId = record.phase === "submitting" ? undefined : facts.withdrawalId
  const { outcome } = messages[0]
  const recovery = outcome?.kind === "recovered" && {
    recoveryTxHash: outcome.l1TxHash,
    recoveryTarget: outcome.beneficiary,
  }
  return encodeRecord({ ...rest, ...facts, withdrawalId, ...recovery })
}
