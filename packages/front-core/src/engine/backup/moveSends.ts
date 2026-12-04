import type { Failure } from "../errors"
import { withOperation, type OperationIndex } from "../operations/operations"
import type {
  BackupRotationRecord,
  LinkRefundRecord,
  MoveChunkRecord,
  MoveSend,
  TokenAmount,
} from "./backupRotations"

/** Where a move send sits: a chunk of the latest run, or a paylink refund. */
export type MoveSendAt = { chunk: number } | { refund: number }

type RefundAt = { refund: number }

/**
 * A move send's state, read from its chain facts and then its latest try's Operation: `claimed`
 * while the Operation is `local`, `submitted` once its hash is out and no block is seen,
 * `included` in a block no L1 checkpoint holds yet, `mined` once one does, and `planned` with no
 * try in flight.
 */
export type MoveSendState = "planned" | "claimed" | "submitted" | "included" | "mined" | "skipped"

/**
 * A move send's state: its checkpoint, its inclusion and a refund's skip first, then its try's
 * Operation joined from `ops`, which must have loaded. The boot sweep keeps a try's Operation until
 * its send is checkpointed ({@link sendOperations}), so a try whose Operation is gone never held a
 * hash, and its send is `planned` again. A try that failed after the node
 * may have taken it stays `submitted`: the move reads its fate by its hash, so a reverted one waits
 * on its checkpoint before the send is cut again.
 */
export function moveSendState(
  send: MoveSend & { skipped?: true },
  ops: OperationIndex,
): MoveSendState {
  if (send.checkpointed) return "mined"
  if (send.inclusion) return "included"
  if (send.skipped) return "skipped"
  const { op } = withOperation(send, ops)
  if (!op) return "planned"
  if (op.state === "local") return "claimed"
  const handedOn = op.txHash !== undefined && send.expiresAtMs !== undefined
  return op.state === "failed" && !handedOn ? "planned" : "submitted"
}

/**
 * The Operations `record`'s move sends still read: each one a send names until it is checkpointed or
 * skipped. The boot sweep keeps them past retention, so the move reads a send's hash until a
 * checkpoint holds it.
 */
export function sendOperations(record: BackupRotationRecord): string[] {
  const sends: Send[] = [
    ...(record.move?.runs.flatMap((run) => run.chunks) ?? []),
    ...(record.refunds?.links ?? []),
  ]
  return sends.flatMap((send) =>
    send.operationId && !send.checkpointed && !("skipped" in send && send.skipped)
      ? [send.operationId]
      : [],
  )
}

/** A read of a try; it applies while the send still names that try's Operation and is not checkpointed. */
type TryRead = { send: MoveSendAt; operationId: string }

export type MoveSendEvent =
  /** A new send at the end of its list, riding covered send `cover` when the approval covers it. */
  | { type: "planned"; send: { chunk: number }; plan: TokenAmount; cover?: number }
  | { type: "planned"; send: RefundAt; plan: { link: string }; cover?: number }
  /**
   * A try whose Operation `operationId` began takes the send, over `read`, the try it read last;
   * a send that moved on since declines it, so a second try of the same send stops here.
   */
  | { type: "claimed"; send: MoveSendAt; operationId: string; read: string | undefined }
  /** The try's hash is on its Operation: the send keeps the try's expiry. */
  | { type: "sent"; send: MoveSendAt; operationId: string; expiresAtMs: number }
  /**
   * The try failed before its hash: planned again, or `skipped` once the refund's link was spent
   * meanwhile. `refused` when the node refused its cover: the cover keeps the refusal so no send
   * rides it again, and a send planned again leaves it. `recut` when the node turned a covered chunk
   * away for its envelope: it leaves its cover unrefused and is cut again with the rest of the run.
   * `declined` closes the prompt.
   */
  | {
      type: "failed"
      send: MoveSendAt
      operationId: string
      refused?: Failure
      recut?: true
      declined?: true
      skipped?: never
    }
  | {
      type: "failed"
      send: RefundAt
      operationId: string
      refused?: Failure
      declined?: true
      skipped: true
    }
  /**
   * The node refused the try's hash outright, so it never entered the mempool: planned again, or
   * `skipped` once the refund's link was spent meanwhile. `refused` as for `failed`.
   */
  | { type: "rejected"; send: MoveSendAt; operationId: string; refused?: Failure; skipped?: never }
  | { type: "rejected"; send: RefundAt; operationId: string; refused?: Failure; skipped: true }
  /** A refund whose link was spent another way, over `read`, the try it read with none in flight. */
  | { type: "skipped"; send: RefundAt; read: string | undefined }
  /** A chunk with no try in flight and no approval covering it, taken out so its amount is cut again. */
  | { type: "trimmed"; send: { chunk: number } }
  /** Seen in a block; `checkpointed` once an L1 checkpoint holds it. */
  | (TryRead & {
      type: "included"
      inclusion: NonNullable<MoveChunkRecord["inclusion"]>
      reverted: boolean
      checkpointed: boolean
    })
  | (TryRead & { type: "mined" })
  /** Reverted for good, or dead: nothing moved. */
  | (TryRead & { type: "dropped" })
  | (TryRead & { type: "pending" })

type Send = MoveChunkRecord | LinkRefundRecord

/** The send planned afresh: its own fields and the covered send it rides, none of its last try. */
function replanned<S extends Send>(send: S): S {
  const {
    operationId: _operationId,
    expiresAtMs: _expiresAtMs,
    inclusion: _inclusion,
    effect: _effect,
    ...kept
  } = send
  return kept as S
}

/** Whether a block or the refund's skip settled the send, so no try takes it. */
const settled = (send: Send) =>
  !!send.inclusion || !!send.checkpointed || ("skipped" in send && !!send.skipped)

/** The send after `event`, or nothing when the event does not apply to it. */
function sendTransition<S extends Send>(send: S, event: MoveSendEvent): S | undefined {
  const trying = (operationId: string) => send.operationId === operationId && !settled(send)
  const heard = (read: TryRead) => send.operationId === read.operationId && !send.checkpointed
  switch (event.type) {
    case "planned":
    case "trimmed":
      return undefined
    case "claimed":
      return send.operationId === event.read && !settled(send)
        ? { ...replanned(send), operationId: event.operationId }
        : undefined
    case "sent":
      return trying(event.operationId) && send.expiresAtMs === undefined
        ? { ...send, expiresAtMs: event.expiresAtMs }
        : undefined
    case "failed":
      if (!trying(event.operationId) || send.expiresAtMs !== undefined) return undefined
      if (event.skipped) return { ...replanned(send), skipped: true }
      return { ...replanned(send), ...((event.refused || event.recut) && { preauth: undefined }) }
    case "rejected":
      if (!trying(event.operationId) || send.expiresAtMs === undefined) return undefined
      if (event.skipped) return { ...replanned(send), skipped: true }
      return { ...replanned(send), ...(event.refused && { preauth: undefined }) }
    case "skipped":
      return send.operationId === event.read && !settled(send)
        ? { ...replanned(send), skipped: true }
        : undefined
    case "included":
      if (!heard(event)) return undefined
      if (event.checkpointed) {
        return event.reverted
          ? replanned(send)
          : { ...send, checkpointed: true, inclusion: event.inclusion, effect: undefined }
      }
      return {
        ...send,
        inclusion: event.inclusion,
        effect: event.reverted ? "reverted" : undefined,
      }
    case "mined":
      return heard(event) ? { ...send, checkpointed: true, effect: undefined } : undefined
    case "dropped":
      return heard(event) ? replanned(send) : undefined
    case "pending":
      return heard(event) && send.inclusion
        ? { ...send, inclusion: undefined, effect: undefined }
        : undefined
  }
}

/** A new planned send, riding `cover` when it has one. */
const planned = <P extends object>(plan: P, cover: number | undefined) => ({
  ...plan,
  ...(cover !== undefined && { preauth: cover }),
})

/**
 * The record after a move send's `event`, or nothing when the event does not apply. Every write of
 * a chunk or a paylink refund goes through it, and with it every guard on one: a send planned only
 * at the end of its list, a try taken only over the try it read and never over a send a block or a
 * skip settled, a write over a try only by that try and before or after its hash as the event
 * needs, and a read only over the try it names.
 */
export function moveSendTransition(
  record: BackupRotationRecord,
  event: MoveSendEvent,
): BackupRotationRecord | undefined {
  const declined = event.type === "failed" && event.declined
  const refused = event.type === "failed" || event.type === "rejected" ? event.refused : undefined
  if ("chunk" in event.send) {
    const at = event.send.chunk
    const runs = record.move?.runs ?? []
    const latest = runs.at(-1)
    if (!latest) return undefined
    const chunk = latest.chunks[at]
    if (event.type === "trimmed") {
      if (!chunk || settled(chunk) || chunk.preauth !== undefined) return undefined
      const chunks = latest.chunks.filter((_, i) => i !== at)
      return { ...record, move: { runs: [...runs.slice(0, -1), { ...latest, chunks }] } }
    }
    const next =
      event.type === "planned" && "token" in event.plan
        ? at === latest.chunks.length
          ? planned(event.plan, event.cover)
          : undefined
        : chunk && sendTransition(chunk, event)
    if (!next) return undefined
    const chunks = [...latest.chunks.slice(0, at), next, ...latest.chunks.slice(at + 1)]
    const run = { ...latest, ...(declined && { declined }), chunks }
    return refusedCover(
      { ...record, move: { runs: [...runs.slice(0, -1), run] } },
      chunk?.preauth,
      refused,
    )
  }
  const at = event.send.refund
  const refunds = record.refunds
  if (!refunds) return undefined
  const link = refunds.links[at]
  const next =
    event.type === "planned" && "link" in event.plan
      ? at === refunds.links.length
        ? planned(event.plan, event.cover)
        : undefined
      : link && sendTransition(link, event)
  if (!next) return undefined
  const links = [...refunds.links.slice(0, at), next, ...refunds.links.slice(at + 1)]
  return refusedCover(
    { ...record, refunds: { ...refunds, ...(declined && { declined }), links } },
    link?.preauth,
    refused,
  )
}

/** The record with covered send `cover` refused under `failure`, so no send rides it again. */
function refusedCover(
  record: BackupRotationRecord,
  cover: number | undefined,
  failure: Failure | undefined,
): BackupRotationRecord {
  if (!record.preauth || cover === undefined || !failure) return record
  const sends = record.preauth.sends.map((s, i) => (i === cover ? { ...s, failure } : s))
  return { ...record, preauth: { ...record.preauth, sends } }
}
