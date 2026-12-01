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
  decodeBackupPointer,
  decodeCredentialList,
  decodeRecordChunk,
  openRecoveryPayload,
  RecoveryEntryKind,
  type RecoveryKey,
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

/** Pages of a tag's logs a read walks: the credential list keeps its oldest ids, so one is enough. */
const PAGES: Record<RecoveryEntryKind, number> = {
  [RecoveryEntryKind.AccountRecord]: MAX_PAGES,
  [RecoveryEntryKind.BackupPointer]: MAX_PAGES,
  [RecoveryEntryKind.CredentialList]: 1,
}

/**
 * The sealed payload of every log under `key`'s tag at each Noticeboard address, oldest first: as
 * many pages per address as its kind reads, each at most the node's page size. Only `key`'s holder
 * opens them.
 */
export async function recoveryPayloads(
  node: LogReader,
  classes: ContractClasses,
  key: Pick<RecoveryKey, "kind" | "tag">,
): Promise<Fr[][]> {
  const tags = await classSiloedTags(classes, DEFAULT_CONTRACTS.noticeboard, key.tag)
  const pages = PAGES[key.kind]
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
 * {@link MAX_LISTED_CREDENTIAL_IDS}. Anyone who knows the tag can list an id, so the oldest win: a
 * later junk id costs a failed match, never a listed id.
 */
export function openCredentialList(key: RecoveryKey, payloads: readonly Fr[][]): Hex[] {
  const ids = new Set<Hex>()
  for (const data of opened(key, payloads)) {
    for (const id of decodeCredentialList(data) ?? []) ids.add(id.toLowerCase() as Hex)
  }
  return [...ids].slice(0, MAX_LISTED_CREDENTIAL_IDS)
}
