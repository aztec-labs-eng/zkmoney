/**
 * A withdrawal's messages: what its burn sent to L1, and what became of each there. A record keeps
 * one entry for each: read and write them through this file.
 */
import type { Address, Hex } from "viem"
import type { WithdrawalPhase, WithdrawalRecord } from "../../core/services/bridge/types"
import { WalletError } from "../errors"

/** Where L1 logs a release, its block as a decimal string. */
type ReleasePlace = { readonly blockNumber: string; readonly logIndex: number }

/**
 * Where a released message's funds went: `paid` to the recipient, or `recovered` to another
 * beneficiary. `unknown` where the writer did not say which. A `payout` beside it is the sum of the
 * recipient's transfers in the release's receipt, other messages' included, or the DAI that the
 * stablecoin executor's recovery for this withdrawal ID sent to the record's `recoveryTarget`.
 */
export type MessageOutcome = { readonly releasedIn?: ReleasePlace } & (
  | {
      readonly kind: "paid" | "recovered"
      readonly beneficiary: Address
      /** Raw units of the token paid out, a decimal string. */
      readonly payout: string
      readonly l1TxHash: Hex
    }
  | { readonly kind: "unknown"; readonly payout?: string; readonly l1TxHash?: Hex }
)

/** A release the user sent from an L1 wallet, and what its receipt said: `failed` is a revert. */
export interface ManualRelease {
  readonly hash: Hex
  readonly state: "pending" | "succeeded" | "failed"
}

/** One L2-to-L1 withdrawal message of a burn. */
export interface WithdrawalMessage {
  /** Raw token units it takes from the balance, a decimal string. Absent while the burn's is. */
  readonly amount?: string
  /**
   * Its finalization request, as the burn's tx broadcast it (oxide-lib `encodeFinalizationData`). A
   * release or a recovery builds from it, with no recovery events, which for a link's burn only the
   * link's keys read.
   */
  readonly finalizationRequest?: Hex
  /**
   * What the portal keys its release on: `sha256(burnTxHash ‖ messageHash)`. Absent while the
   * message is unbound: the burn's effect on L2 is not read yet.
   */
  readonly withdrawalId?: Hex
  /** The hash the burn's DA attests, which `withdrawalId` derives from. Absent while it is not read. */
  readonly messageHash?: Hex
  /** L1 released it, whoever sent the release. Never undone. */
  readonly released: boolean
  /** Absent until it is released. */
  readonly outcome?: MessageOutcome
  readonly manualRelease?: ManualRelease
}

/** The record field that holds its messages. */
export type WithdrawalMessageFields = Pick<WithdrawalRecord, "messages">

/**
 * One message's facts, by the names an older build stores them under on the record itself. What
 * reads or writes a record's one message uses them.
 */
export interface WithdrawalMessageFacts {
  withdrawalId?: Hex
  finalizationRequest?: Hex
  /** L1 tx hash of the release, omitted when ambiguous. */
  l1TxHash?: Hex
  /** Anyone can run an escrow, so a run or recovery is the message's only when logged after this. */
  releasedIn?: ReleasePlace
  /** The `payout` of the message's outcome, raw token units: the recipient's, or a recovery's. */
  receivedAmount?: string
  /** The L1 tx of a manual release that succeeded, so it is not offered again. */
  finalizeTxHash?: Hex
}

/** Phases reached only by observing the L1 release; nothing local outranks or unwinds them. */
export const RELEASED_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "swapping",
  "bridging",
  "recoverable",
  "recovered",
  "done",
])

/** Every message of the record's burn. */
export function withdrawalMessages(record: WithdrawalMessageFields): readonly WithdrawalMessage[] {
  return record.messages
}

/** A burn of several has no one ID, release or payout to answer with. */
function onlyMessage(record: WithdrawalMessageFields): WithdrawalMessage {
  const [message, ...others] = withdrawalMessages(record)
  if (!message || others.length)
    throw new WalletError("invariant", `withdrawal: one message read of ${record.messages.length}`)
  return message
}

const factsOf = (message: WithdrawalMessage): WithdrawalMessageFacts => ({
  withdrawalId: message.withdrawalId,
  finalizationRequest: message.finalizationRequest,
  l1TxHash: message.outcome?.l1TxHash,
  releasedIn: message.outcome?.releasedIn,
  receivedAmount: message.outcome?.payout,
  finalizeTxHash:
    message.manualRelease?.state === "succeeded" ? message.manualRelease.hash : undefined,
})

/** The flat facts of the record's one message. Throws on a record of several. */
export const withdrawalMessageFacts = (
  record: WithdrawalMessageFields,
): Readonly<WithdrawalMessageFacts> => factsOf(onlyMessage(record))

/**
 * What a patch spreads to change the record's one message. A fact `changes` leaves out keeps its
 * stored value, and one it sets to `undefined` is cleared. One write makes one call, with all its
 * changes.
 */
export function withdrawalMessageFields(changes: Readonly<WithdrawalMessageFacts>): {
  message: Readonly<WithdrawalMessageFacts>
} {
  return { message: changes }
}

/**
 * `record` with `changes` made to its one message, whose amount and release follow the record's own
 * fields. What a fact cannot say (the attested hash, an outcome's kind, a manual release that did
 * not succeed) stays while the facts it came with do. A changed withdrawal ID drops the attested
 * hash and the manual release. A record of several takes no `changes`.
 */
export function withMessageFacts(
  record: WithdrawalRecord,
  changes?: Readonly<WithdrawalMessageFacts>,
): WithdrawalRecord {
  if (!changes && withdrawalMessages(record).length !== 1) return record
  const held = onlyMessage(record)
  const before = factsOf(held)
  const facts = { ...before, ...changes }
  const { withdrawalId, l1TxHash, releasedIn, receivedAmount: payout, finalizeTxHash } = facts
  const sameId = withdrawalId === held.withdrawalId
  const released = held.released || RELEASED_PHASES.has(record.phase)
  const read = released || l1TxHash || releasedIn || payout
  const outcome: MessageOutcome | undefined =
    held.outcome && l1TxHash === before.l1TxHash && payout === before.receivedAmount
      ? { ...held.outcome, releasedIn }
      : read
      ? { kind: "unknown", payout, l1TxHash, releasedIn }
      : undefined
  const message: WithdrawalMessage = {
    amount: record.rawAmount ?? held.amount,
    finalizationRequest: facts.finalizationRequest,
    withdrawalId,
    messageHash: sameId ? held.messageHash : undefined,
    released,
    outcome,
    manualRelease:
      sameId && finalizeTxHash === before.finalizeTxHash
        ? held.manualRelease
        : changes?.finalizeTxHash && { hash: changes.finalizeTxHash, state: "succeeded" },
  }
  return { ...record, messages: [message] }
}
