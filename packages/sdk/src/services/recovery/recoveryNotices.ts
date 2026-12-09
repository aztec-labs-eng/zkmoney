// Where the recovery entries live: posts on the Noticeboard, found by tags siloed under every class
// it has had here. See recoveryEntries.ts for what they hold.

import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { LogCursor, type LogResult } from "@aztec-labs/stdlib/logs"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import type { Hex } from "viem"
import type { ContractClasses } from "../helpers/contractClasses.js"
import { classSiloedTags } from "../noticeboard/classSiloedTags.js"
import {
  type AccountRecord,
  assembleAccountRecords,
  type BackupPointer,
  credentialListIds,
  decodeBackupPointer,
  decodeRecordChunk,
  openRecoveryPayload,
  RecoveryEntryKind,
  type RecoveryKey,
} from "./recoveryEntries.js"

/** The most credential ids a reader takes from the list, oldest first. */
export const MAX_LISTED_CREDENTIAL_IDS = 8

/**
 * Pages of a tag's logs a record or pointer read walks, oldest first, before it refuses. Only the
 * secret's holder can post under its tag, and each rotation adds a few logs, so no account comes
 * near it.
 */
const MAX_PAGES = 64
/** Logs per tag per page: the node's `MAX_LOGS_PER_TAG`. */
export const RECOVERY_LOG_PAGE_SIZE = 20

/** A tag's logs ran past {@link MAX_PAGES} pages, so the newest entry may be among those unread. */
export class RecoveryLogsOverflowError extends Error {
  constructor(readonly kind: RecoveryEntryKind) {
    super(`More than ${MAX_PAGES * RECOVERY_LOG_PAGE_SIZE} logs under one recovery tag`)
    this.name = "RecoveryLogsOverflowError"
  }
}

type LogReader = Pick<AztecNode, "getPrivateLogsByTags">

const logOrder = (a: LogResult, b: LogResult): number =>
  Number(a.blockNumber) - Number(b.blockNumber) ||
  a.txIndexWithinBlock - b.txIndexWithinBlock ||
  a.logIndexWithinTx - b.logIndexWithinTx

/**
 * The sealed payload of every log under `key`'s tag at each Noticeboard address, oldest first. A
 * record or pointer read pages until each address's logs run out, since the newest entry is the
 * last; it throws {@link RecoveryLogsOverflowError} rather than answer from part of them. The
 * credential list keeps its oldest ids, so it reads one page. Only `key`'s holder opens them.
 */
export async function recoveryPayloads(
  node: LogReader,
  classes: ContractClasses,
  key: Pick<RecoveryKey, "kind" | "tag">,
): Promise<Fr[][]> {
  const tags = await classSiloedTags(classes, DEFAULT_CONTRACTS.noticeboard, key.tag)
  const listing = key.kind === RecoveryEntryKind.CredentialList
  const found: LogResult[] = []
  let queries = tags.map((tag) => ({ tag, afterLog: undefined as LogCursor | undefined }))
  for (let page = 0; queries.length > 0; page++) {
    if (page === MAX_PAGES) throw new RecoveryLogsOverflowError(key.kind)
    const results = await node.getPrivateLogsByTags({
      tags: queries,
      limitPerTag: RECOVERY_LOG_PAGE_SIZE,
    })
    found.push(...results.flat())
    if (listing) break
    queries = queries.flatMap((query, i) => {
      const logs = results[i]!
      return logs.length === RECOVERY_LOG_PAGE_SIZE
        ? [{ tag: query.tag, afterLog: LogCursor.fromLog(logs.at(-1)!) }]
        : []
    })
  }
  return found.sort(logOrder).map((log) => log.logData.slice(1))
}

/** The payloads that open under `key`, oldest first. */
const opened = (key: RecoveryKey, payloads: readonly Fr[][]): Uint8Array[] =>
  payloads.flatMap((payload) => {
    const data = openRecoveryPayload(key, payload)
    return data ? [data] : []
  })

/** The newest whole account record among `payloads` that opens under `key`, or undefined for none. */
export function openAccountRecord(
  key: RecoveryKey,
  payloads: readonly Fr[][],
): AccountRecord | undefined {
  const chunks = opened(key, payloads).flatMap((data) => {
    const chunk = decodeRecordChunk(data)
    return chunk ? [chunk] : []
  })
  return newestRecord(assembleAccountRecords(chunks))
}

/** The highest sequence wins; among equals, the one completed last. */
export function newestRecord(records: readonly AccountRecord[]): AccountRecord | undefined {
  return records.reduce<AccountRecord | undefined>(
    (best, record) => (best && best.sequence > record.sequence ? best : record),
    undefined,
  )
}

/** The newest backup pointer among `payloads` that opens under `key`, or undefined for none. */
export function openBackupPointer(
  key: RecoveryKey,
  payloads: readonly Fr[][],
): BackupPointer | undefined {
  const pointers = opened(key, payloads).flatMap((data) => {
    const pointer = decodeBackupPointer(data)
    return pointer ? [pointer] : []
  })
  return pointers.at(-1)
}

/**
 * The credential ids a credential list among `payloads` names, oldest first and at most
 * {@link MAX_LISTED_CREDENTIAL_IDS}. Anyone who knows the name can list an id under its tag, and the
 * oldest win, so junk listed after the owner's list costs only a failed match. Junk listed before
 * it, {@link MAX_LISTED_CREDENTIAL_IDS} ids from someone who knew the name first, hides the owner's
 * ids. That is an accepted risk: it loses only the sign-in that names the backup before the sweep,
 * and no money moves.
 */
export function openCredentialList(key: RecoveryKey, payloads: readonly Fr[][]): Hex[] {
  const ids = new Set(credentialListIds(opened(key, payloads)).map((id) => id.toLowerCase() as Hex))
  return [...ids].slice(0, MAX_LISTED_CREDENTIAL_IDS)
}
