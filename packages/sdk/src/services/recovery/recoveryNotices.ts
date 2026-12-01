// Where the recovery entries live: posts on the Noticeboard, found by tags siloed under every class
// it has had here. See recoveryEntries.ts for what they hold.

import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { LogCursor, type LogResult } from "@aztec-labs/stdlib/logs"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { type Hex, hexToBytes } from "viem"
import type { ContractClasses } from "../helpers/contractClasses.js"
import { classSiloedTags } from "../noticeboard/classSiloedTags.js"
import {
  type AccountRecord,
  assembleAccountRecords,
  type BackupPointer,
  decodeBackupPointer,
  decodeCredentialList,
  decodeRecordChunk,
  openRecoveryPayload,
  RecoveryEntryKind,
  type RecoveryKey,
  recoveryKey,
} from "./recoveryEntries.js"

/** The most credential ids a reader takes from the list, oldest first. */
export const MAX_LISTED_CREDENTIAL_IDS = 8

/** Pages of a tag's logs a record or pointer read walks, oldest first, before it stops. */
const MAX_PAGES = 4
/** Logs per tag per page: the node's `MAX_LOGS_PER_TAG`. */
const PAGE_SIZE = 20

type LogReader = Pick<AztecNode, "getPrivateLogsByTags">

const logOrder = (a: LogResult, b: LogResult): number =>
  Number(a.blockNumber) - Number(b.blockNumber) ||
  a.txIndexWithinBlock - b.txIndexWithinBlock ||
  a.logIndexWithinTx - b.logIndexWithinTx

/**
 * Every log under `key`'s tag at each Noticeboard address, oldest first: up to `pages` pages per
 * address, each at most the node's page size.
 */
async function logsUnder(
  node: LogReader,
  classes: ContractClasses,
  key: RecoveryKey,
  pages: number,
): Promise<LogResult[]> {
  const tags = await classSiloedTags(classes, DEFAULT_CONTRACTS.noticeboard, key.tag)
  const found: LogResult[] = []
  let queries = tags.map((tag) => ({ tag, afterLog: undefined as LogCursor | undefined }))
  for (let page = 0; page < pages && queries.length > 0; page++) {
    const results = await node.getPrivateLogsByTags({ tags: queries, limitPerTag: PAGE_SIZE })
    found.push(...results.flat())
    queries = queries.flatMap((query, i) => {
      const logs = results[i]!
      return logs.length === PAGE_SIZE
        ? [{ tag: query.tag, afterLog: LogCursor.fromLog(logs.at(-1)!) }]
        : []
    })
  }
  return found.sort(logOrder)
}

/** The payloads under `key` that open, oldest first. */
async function openedUnder(
  node: LogReader,
  classes: ContractClasses,
  key: RecoveryKey,
  pages: number,
): Promise<Uint8Array[]> {
  const logs = await logsUnder(node, classes, key, pages)
  return logs.flatMap((log) => {
    const data = openRecoveryPayload(key, log.logData.slice(1))
    return data ? [data] : []
  })
}

/** The newest whole account record the master secret's holder wrote, or undefined for none. */
export async function readAccountRecord(
  node: LogReader,
  classes: ContractClasses,
  masterSecret: Uint8Array,
): Promise<AccountRecord | undefined> {
  const key = await recoveryKey(RecoveryEntryKind.AccountRecord, masterSecret)
  const chunks = (await openedUnder(node, classes, key, MAX_PAGES)).flatMap((data) => {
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

/** The newest pointer sealed under `secret` ({@link backupPointerEntry}), or undefined for none. */
export async function readBackupPointer(
  node: LogReader,
  classes: ContractClasses,
  secret: Uint8Array,
): Promise<BackupPointer | undefined> {
  const key = await recoveryKey(RecoveryEntryKind.BackupPointer, secret)
  const pointers = (await openedUnder(node, classes, key, MAX_PAGES)).flatMap((data) => {
    const pointer = decodeBackupPointer(data)
    return pointer ? [pointer] : []
  })
  return pointers.at(-1)
}

/**
 * The credential ids listed for the tag with this name hash, oldest first and at most
 * {@link MAX_LISTED_CREDENTIAL_IDS}. Anyone who knows the tag can list an id, so the oldest win: a
 * later junk id costs a failed match, never a listed id.
 */
export async function readCredentialList(
  node: LogReader,
  classes: ContractClasses,
  nameHash: Hex,
): Promise<Hex[]> {
  const key = await recoveryKey(RecoveryEntryKind.CredentialList, hexToBytes(nameHash))
  const ids = new Set<Hex>()
  for (const data of await openedUnder(node, classes, key, 1)) {
    for (const id of decodeCredentialList(data) ?? []) ids.add(id.toLowerCase() as Hex)
  }
  return [...ids].slice(0, MAX_LISTED_CREDENTIAL_IDS)
}
