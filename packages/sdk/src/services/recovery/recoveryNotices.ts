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

export const MAX_LISTED_CREDENTIAL_IDS = 8

const MAX_PAGES = 64
export const RECOVERY_LOG_PAGE_SIZE = 20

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

const opened = (key: RecoveryKey, payloads: readonly Fr[][]): Uint8Array[] =>
  payloads.flatMap((payload) => {
    const data = openRecoveryPayload(key, payload)
    return data ? [data] : []
  })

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

export function newestRecord(records: readonly AccountRecord[]): AccountRecord | undefined {
  return records.reduce<AccountRecord | undefined>(
    (best, record) => (best && best.sequence > record.sequence ? best : record),
    undefined,
  )
}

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

export function openCredentialList(key: RecoveryKey, payloads: readonly Fr[][]): Hex[] {
  const ids = new Set(credentialListIds(opened(key, payloads)).map((id) => id.toLowerCase() as Hex))
  return [...ids].slice(0, MAX_LISTED_CREDENTIAL_IDS)
}
