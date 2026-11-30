import type { Hex } from "viem"
import type { Failure } from "../errors"
import type {
  BackupRotationRecord,
  LinkRefundRecord,
  MoveChunkRecord,
  TokenAmount,
} from "./backupRotations"

/** Where a move send sits: a chunk of the latest run, or a paylink refund. */
export type MoveSendAt = { chunk: number } | { refund: number }

type RefundAt = { refund: number }

/** A read of a send's hash; it applies while the send still holds that hash and is not `mined`. */
type HashRead = { send: MoveSendAt; txHash: Hex }

export type MoveSendEvent =
  /** A new send at the end of its list, riding covered send `cover` when the approval covers it. */
  | { type: "planned"; send: { chunk: number }; plan: TokenAmount; cover?: number }
  | { type: "planned"; send: RefundAt; plan: { link: string }; cover?: number }
  /** A send takes a planned send; it holds it until its hash. */
  | { type: "claimed"; send: MoveSendAt; claim: { id: string; session: string } }
  /** The send holding it got its hash. */
  | { type: "sent"; send: MoveSendAt; claim: string; txHash: Hex; expiresAtMs: number }
  /**
   * The send holding it failed before its hash: planned again, or `skipped` once the refund's link
   * was spent meanwhile. `refused` when the node refused its cover: the cover keeps the refusal so
   * no send rides it again, and a send planned again leaves it. `recut` when the node turned a
   * covered chunk away for its envelope: it leaves its cover unrefused and is cut again with the
   * rest of the run. `declined` closes the prompt.
   */
  | {
      type: "failed"
      send: MoveSendAt
      claim: string
      refused?: Failure
      recut?: true
      declined?: true
      skipped?: never
    }
  | {
      type: "failed"
      send: RefundAt
      claim: string
      refused?: Failure
      declined?: true
      skipped: true
    }
  /**
   * The node refused the send's hash outright, so it never entered the mempool: planned again with
   * no hash, or `skipped` once the refund's link was spent meanwhile. `refused` as for `failed`.
   */
  | { type: "rejected"; send: MoveSendAt; txHash: Hex; refused?: Failure; skipped?: never }
  | { type: "rejected"; send: RefundAt; txHash: Hex; refused?: Failure; skipped: true }
  /** A planned refund whose link was spent another way. */
  | { type: "skipped"; send: RefundAt }
  /** A planned chunk no approval covers, taken out of the run so its amount is cut again. */
  | { type: "trimmed"; send: { chunk: number } }
  /** A claim from a life of the wallet other than `session`: no send is behind it. */
  | { type: "released"; send: MoveSendAt; session: string }
  /** Seen in a block; `checkpointed` once an L1 checkpoint holds it. */
  | (HashRead & {
      type: "included"
      inclusion: NonNullable<MoveChunkRecord["inclusion"]>
      reverted: boolean
      checkpointed: boolean
    })
  | (HashRead & { type: "mined" })
  /** Reverted for good, or dead: nothing moved. */
  | (HashRead & { type: "dropped" })
  | (HashRead & { type: "pending" })

type Send = MoveChunkRecord | LinkRefundRecord

/** The send planned afresh: its own fields and the covered send it rides, none of its last try. */
function replanned<S extends Send>(send: S): S {
  const {
    state: _state,
    claim: _claim,
    txHash: _txHash,
    expiresAtMs: _expiresAtMs,
    inclusion: _inclusion,
    effect: _effect,
    ...kept
  } = send
  return { ...kept, state: "planned" } as S
}

/** The send after `event`, or nothing when the event does not apply to it. */
function sendTransition<S extends Send>(send: S, event: MoveSendEvent): S | undefined {
  const held = (claim: string) => send.state === "claimed" && send.claim?.id === claim
  const heard = (read: HashRead) => send.txHash === read.txHash && send.state !== "mined"
  switch (event.type) {
    case "planned":
    case "trimmed":
      return undefined
    case "claimed":
      return send.state === "planned"
        ? { ...send, state: "claimed", claim: event.claim }
        : undefined
    case "sent":
      if (!held(event.claim)) return undefined
      return {
        ...send,
        state: "submitted",
        claim: undefined,
        txHash: event.txHash,
        expiresAtMs: event.expiresAtMs,
      }
    case "failed":
      if (!held(event.claim)) return undefined
      if (event.skipped) return { ...send, state: "skipped", claim: undefined }
      return {
        ...send,
        state: "planned",
        claim: undefined,
        ...((event.refused || event.recut) && { preauth: undefined }),
      }
    case "rejected":
      if (send.state !== "submitted" || send.txHash !== event.txHash) return undefined
      if (event.skipped) return { ...replanned(send), state: "skipped" }
      return { ...replanned(send), ...(event.refused && { preauth: undefined }) }
    case "skipped":
      return send.state === "planned" ? { ...send, state: "skipped" } : undefined
    case "released":
      return send.state === "claimed" && send.claim?.session !== event.session
        ? replanned(send)
        : undefined
    case "included":
      if (!heard(event)) return undefined
      if (event.checkpointed) {
        return event.reverted
          ? replanned(send)
          : { ...send, state: "mined", inclusion: event.inclusion, effect: undefined }
      }
      return {
        ...send,
        state: "included",
        inclusion: event.inclusion,
        effect: event.reverted ? "reverted" : undefined,
      }
    case "mined":
      return heard(event) ? { ...send, state: "mined", effect: undefined } : undefined
    case "dropped":
      return heard(event) ? replanned(send) : undefined
    case "pending":
      return heard(event) && send.state === "included"
        ? { ...send, state: "submitted", inclusion: undefined, effect: undefined }
        : undefined
  }
}

/** A new planned send, riding `cover` when it has one. */
const planned = <P extends object>(plan: P, cover: number | undefined) => ({
  ...plan,
  state: "planned" as const,
  ...(cover !== undefined && { preauth: cover }),
})

/**
 * The record after a move send's `event`, or nothing when the event does not apply. Every write of
 * a chunk or a paylink refund goes through it, and with it every guard on one: a send planned only
 * at the end of its list, a claim taken only from a planned send, a write over a held send only by
 * the send holding it, a refusal or a read only over the hash it names.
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
      if (chunk?.state !== "planned" || chunk.preauth !== undefined) return undefined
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
