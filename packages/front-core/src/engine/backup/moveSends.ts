import type { Failure } from "../errors"
import { withOperation, type OperationIndex } from "../operations/operations"
import type {
  BackupRotationRecord,
  LinkRefundRecord,
  MoveChunkRecord,
  MoveSend,
  TokenAmount,
} from "./backupRotations"

export type MoveSendAt = { chunk: number } | { refund: number }

type RefundAt = { refund: number }

export type MoveSendState = "planned" | "claimed" | "submitted" | "included" | "mined" | "skipped"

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

type TryRead = { send: MoveSendAt; operationId: string }

export type MoveSendEvent =
  | { type: "planned"; send: { chunk: number }; plan: TokenAmount; cover?: number }
  | { type: "planned"; send: RefundAt; plan: { link: string }; cover?: number }
  | { type: "claimed"; send: MoveSendAt; operationId: string; read: string | undefined }
  | { type: "sent"; send: MoveSendAt; operationId: string; expiresAtMs: number }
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
  | { type: "rejected"; send: MoveSendAt; operationId: string; refused?: Failure; skipped?: never }
  | { type: "rejected"; send: RefundAt; operationId: string; refused?: Failure; skipped: true }
  | { type: "skipped"; send: RefundAt; read: string | undefined }
  | { type: "trimmed"; send: { chunk: number } }
  | (TryRead & {
      type: "included"
      inclusion: NonNullable<MoveChunkRecord["inclusion"]>
      reverted: boolean
      checkpointed: boolean
    })
  | (TryRead & { type: "mined" })
  | (TryRead & { type: "dropped" })
  | (TryRead & { type: "pending" })

type Send = MoveChunkRecord | LinkRefundRecord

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

const settled = (send: Send) =>
  !!send.inclusion || !!send.checkpointed || ("skipped" in send && !!send.skipped)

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

const planned = <P extends object>(plan: P, cover: number | undefined) => ({
  ...plan,
  ...(cover !== undefined && { preauth: cover }),
})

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

function refusedCover(
  record: BackupRotationRecord,
  cover: number | undefined,
  failure: Failure | undefined,
): BackupRotationRecord {
  if (!record.preauth || cover === undefined || !failure) return record
  const sends = record.preauth.sends.map((s, i) => (i === cover ? { ...s, failure } : s))
  return { ...record, preauth: { ...record.preauth, sends } }
}
