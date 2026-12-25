/**
 * What changes a withdrawal's messages, one event for each thing that can become known of one. The
 * record's Transition applies them, and nothing else writes a message.
 */
import type { Hex } from "viem"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import {
  withdrawalMessages,
  type ManualRelease,
  type MessageOutcome,
  type WithdrawalMessage,
} from "./withdrawalMessage"

/**
 * A burn as a writer read it. A reorg, a replaced transaction or a revival moves it on, and what
 * the writer learned meanwhile is of a burn that is no longer there.
 */
export interface BurnSeen {
  readonly l2TxHash: string | undefined
  readonly reorgEpoch: number | undefined
}

export const burnSeen = ({
  l2TxHash,
  reorgEpoch,
}: Pick<WithdrawalRecord, "l2TxHash" | "reorgEpoch">): BurnSeen => ({ l2TxHash, reorgEpoch })

export const sameHash = (a: string | undefined, b: string | undefined): boolean =>
  a?.toLowerCase() === b?.toLowerCase()

/** Whether the record's burn is no longer the one `seen` names. One not sent yet takes any hash. */
export const burnMoved = (record: WithdrawalRecord, seen: BurnSeen): boolean =>
  (record.l2TxHash !== undefined && !sameHash(record.l2TxHash, seen.l2TxHash)) ||
  (record.reorgEpoch ?? 0) !== (seen.reorgEpoch ?? 0)

/** What names a message, once its burn says so. */
export type MessageIdentity = Pick<
  WithdrawalMessage,
  "amount" | "finalizationRequest" | "messageHash"
> & { readonly withdrawalId: Hex }

/** Undefined from a writer that read a record's one message before its ID was known. */
type OfMessage = { withdrawalId: Hex | undefined }

/** What a writer learned of a record's messages. */
export type WithdrawalMessageEvent = BurnSeen &
  (
    | { type: "bound"; identities: readonly MessageIdentity[] }
    /** Every message of the burn, as the chain holds them. */
    | { type: "reconciled"; identities: readonly MessageIdentity[] }
    /** L1 reads it spent. */
    | ({ type: "messageReleased" } & OfMessage)
    /** What its release's receipt or logs say. */
    | ({ type: "messageOutcome"; outcome: MessageOutcome } & OfMessage)
    /**
     * The user sent a release for it, or that release's receipt is in. `sent` is the hash it was
     * sent under, where its wallet sped it up and it mined under another. `prior` is the submission
     * the message held when this one was sent, and still holds where this one's `pending` was not
     * saved.
     */
    | ({ type: "manualRelease"; release: ManualRelease; sent?: Hex; prior?: Hex } & OfMessage)
  )

/**
 * The record's messages after `event`, or undefined when it is refused:
 * - Every event is, once the burn moved past what its writer read.
 * - `bound` names each message, and all at once, whatever the order: the one that holds an ID
 *   already, else an unbound one of the same amount. Only a burn of one takes an ID with no amount.
 *   What is known of its release stays.
 * - `reconciled` needs a message without an ID. It binds as `bound` does where that takes the
 *   identities. Else they take the place of the list, which was never the burn's, and one whose ID
 *   the list held keeps what is known of its release.
 * - `messageOutcome` needs the release first, and an `unknown` one adds only the release's place to
 *   what a receipt settled.
 * - A `manualRelease` result needs the message to hold that submission, its `prior` one or none. A
 *   new submission takes the place of one that did not succeed.
 */
export function messagesAfter(
  record: WithdrawalRecord,
  event: WithdrawalMessageEvent,
): readonly WithdrawalMessage[] | undefined {
  if (burnMoved(record, event)) return undefined
  const held = withdrawalMessages(record)
  if (event.type === "bound") return bind(held, event.identities)
  if (event.type === "reconciled") return reconcile(held, event.identities)
  const { withdrawalId } = event
  const at = withdrawalId
    ? held.findIndex((m) => sameHash(m.withdrawalId, withdrawalId))
    : held.length === 1
    ? 0
    : -1
  const next = at < 0 ? undefined : messageAfter(held[at], event)
  return next && held.map((m, i) => (i === at ? next : m))
}

function bind(
  held: readonly WithdrawalMessage[],
  identities: readonly MessageIdentity[],
): readonly WithdrawalMessage[] | undefined {
  const ids = new Set(identities.map((identity) => identity.withdrawalId.toLowerCase()))
  if (identities.length !== held.length || ids.size !== held.length) return undefined
  const left = [...identities]
  const take = (names: (identity: MessageIdentity) => boolean) => {
    const at = left.findIndex(names)
    return at < 0 ? undefined : left.splice(at, 1)[0]
  }
  const sameAmount = (m: WithdrawalMessage, identity: MessageIdentity) =>
    m.amount && identity.amount ? m.amount === identity.amount : held.length === 1
  // An ID goes to the message that holds it before an unbound one can take it by its amount.
  const holders = held.map(
    (m) => m.withdrawalId && take((identity) => sameHash(m.withdrawalId, identity.withdrawalId)),
  )
  const next = held.flatMap((m, i) => {
    const identity =
      holders[i] || (m.withdrawalId ? undefined : take((identity) => sameAmount(m, identity)))
    if (!identity) return []
    // Field by field: an identity read off a whole message brings nothing of its release.
    return {
      ...m,
      withdrawalId: identity.withdrawalId,
      amount: identity.amount ?? m.amount,
      finalizationRequest: identity.finalizationRequest ?? m.finalizationRequest,
      messageHash: identity.messageHash ?? m.messageHash,
    }
  })
  return next.length === held.length ? next : undefined
}

function reconcile(
  held: readonly WithdrawalMessage[],
  identities: readonly MessageIdentity[],
): readonly WithdrawalMessage[] | undefined {
  if (held.every((m) => m.withdrawalId)) return undefined
  const holder = (id: Hex) => held.find((m) => sameHash(m.withdrawalId, id))
  return (
    bind(held, identities) ??
    identities.map((identity) => ({
      released: false,
      ...holder(identity.withdrawalId),
      ...identity,
    }))
  )
}

function messageAfter(
  message: WithdrawalMessage,
  event: Exclude<WithdrawalMessageEvent, { type: "bound" | "reconciled" }>,
): WithdrawalMessage | undefined {
  switch (event.type) {
    case "messageReleased":
      return { ...message, released: true, outcome: message.outcome ?? { kind: "unknown" } }
    case "messageOutcome":
      return withOutcome(message, event.outcome)
    case "manualRelease": {
      const held = message.manualRelease
      const { release, sent = release.hash, prior } = event
      if (held?.state === "succeeded") return undefined
      const holds = sameHash(held?.hash, sent)
      const stale = release.state === "pending" ? holds : !holds && !sameHash(held?.hash, prior)
      return held && stale ? undefined : { ...message, manualRelease: release }
    }
  }
}

function withOutcome(
  message: WithdrawalMessage,
  found: MessageOutcome,
): WithdrawalMessage | undefined {
  if (!message.released) return undefined
  const { outcome: held } = message
  const outcome =
    held && held.kind !== "unknown" && found.kind === "unknown"
      ? { ...held, releasedIn: held.releasedIn ?? found.releasedIn }
      : { ...held, ...found }
  return { ...message, outcome }
}

/**
 * How a record ends once its recovery account took back every message of its burn; undefined unless
 * each outcome says so. One release alone names where a record's funds went.
 */
export function recoveredEnding(
  outcomes: readonly (MessageOutcome | undefined)[],
):
  | (Pick<WithdrawalRecord, "recoveryTxHash" | "recoveryTarget"> & { phase: "recovered" })
  | undefined {
  const recovered = outcomes.flatMap((o) => (o?.kind === "recovered" ? [o] : []))
  if (!recovered.length || recovered.length < outcomes.length) return undefined
  const [{ l1TxHash: recoveryTxHash, beneficiary: recoveryTarget }, ...others] = recovered
  return { phase: "recovered", ...(others.length ? {} : { recoveryTxHash, recoveryTarget }) }
}

/** A message one read of L1 showed spent, and what was found of its release. */
export interface SpentMessage {
  readonly withdrawalId: Hex
  readonly outcome: MessageOutcome
}

/** The record's messages with what `spent` found of each; undefined unless it names every one. */
export function settledMessages(
  record: WithdrawalRecord,
  spent: readonly SpentMessage[],
): readonly WithdrawalMessage[] | undefined {
  const held = withdrawalMessages(record)
  const next = held.flatMap((m) => {
    const read = spent.find(({ withdrawalId }) => sameHash(withdrawalId, m.withdrawalId))
    return (read && withOutcome(m, read.outcome)) ?? []
  })
  return next.length === held.length ? next : undefined
}

/** Each message with nothing known of its release: a reorg took back what was read and sent. */
export const unobserved = (messages: readonly WithdrawalMessage[]): readonly WithdrawalMessage[] =>
  messages.map((m) => ({ ...m, released: false, outcome: undefined, manualRelease: undefined }))

/** {@link unobserved}, and unbound: what named each message was of the burn's old transaction. */
export const unbound = (messages: readonly WithdrawalMessage[]): readonly WithdrawalMessage[] =>
  unobserved(messages).map((m) => ({
    ...m,
    withdrawalId: undefined,
    finalizationRequest: undefined,
    messageHash: undefined,
  }))
