import { bytesToBase64Url, type CreatedRedEnvelope, type RedEnvelopeParams } from "@obsidion/sdk"
import type { Database, Write } from "../store/database"
import { WalletError } from "../errors"
import type { OperationRecord } from "../operations/operationTransition"
import { persistentStore, type RecordSet } from "../store/persistentStore"
import { memoryStore, type ReadonlyStore } from "../store/store"

/**
 * A red envelope this account opened. Its seed is the one thing the chain cannot give back: the envelope's secret,
 * its address and its short link all derive from it, and the sender needs them to find the envelope again, share it
 * and send the unclaimed rest back.
 */
export interface RedEnvelopeRecord {
  /** The envelope's address; the record key. */
  envelope: string
  /** The short link's seed, base64url. */
  seed: string
  classId: string
  chainId: number
  rollupVersion: number
  /** What the envelope holds, in base units, as a decimal string. */
  total: string
  shares: number
  /** The operation that opened the envelope. */
  operationId?: string
  createdAt: number
}

/** The envelopes this account opened, saved before each opening batch is sent. */
export interface RedEnvelopes {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<RedEnvelopeRecord>>
  put(record: RedEnvelopeRecord, w?: Write): Promise<void>
}

/** The record of an envelope `createRedEnvelope` opened on `terms`, when its link carries a seed. */
export function redEnvelopeRecord(
  created: CreatedRedEnvelope,
  terms: Pick<RedEnvelopeParams, "total" | "shares">,
  createdAt: number,
  operationId?: string,
): RedEnvelopeRecord {
  const { link } = created
  if (!link.seed)
    throw new WalletError("invariant", "a created red envelope's link carries its seed")
  return {
    envelope: created.envelope.toString().toLowerCase(),
    seed: bytesToBase64Url(link.seed),
    classId: link.classId.toString(),
    chainId: link.chainId,
    rollupVersion: link.rollupVersion,
    total: terms.total.toString(),
    shares: terms.shares,
    ...(operationId !== undefined && { operationId }),
    createdAt,
  }
}

/** A visitor's envelopes: none. */
export const NO_RED_ENVELOPES = memoryStore<RecordSet<RedEnvelopeRecord>>({
  records: [],
  loaded: true,
  failed: false,
}).readonly

/** An envelope on the account's list. */
export interface RedEnvelopeRow {
  record: RedEnvelopeRecord
  /** Its class is the one this build opens envelopes with; an older class's envelope does not open here. */
  current: boolean
  /** Its opening batch is still proving or waiting on the chain. */
  opening: boolean
}

/**
 * The account's envelopes, newest first, each against `classId`, the class this build opens envelopes with. An
 * envelope whose opening failed holds nothing, and is left off.
 */
export function redEnvelopeRows(
  envelopes: RecordSet<RedEnvelopeRecord>,
  operations: RecordSet<OperationRecord>,
  classId: string,
): RedEnvelopeRow[] {
  const states = new Map(operations.records.map((op) => [op.operationId, op.state]))
  const stateOf = ({ operationId }: RedEnvelopeRecord) =>
    operationId === undefined ? undefined : states.get(operationId)
  return envelopes.records
    .filter((record) => stateOf(record) !== "failed")
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((record) => ({
      record,
      current: record.classId.toLowerCase() === classId.toLowerCase(),
      opening: stateOf(record) === "local" || stateOf(record) === "sent",
    }))
}

export function createRedEnvelopes({ db }: { db: Database }): RedEnvelopes {
  const store = persistentStore<RedEnvelopeRecord>(db, {
    prefix: "acct/redEnvelopes",
    version: 1,
    id: (record) => record.envelope,
    load: "all",
  })
  return { ready: store.ready, view: store.view, put: (record, w) => store.put(record, w) }
}
