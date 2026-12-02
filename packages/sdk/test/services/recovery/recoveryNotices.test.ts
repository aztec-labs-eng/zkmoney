import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { computeSiloedPrivateLogFirstField } from "@aztec-labs/stdlib/hash"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import { MAX_LOGS_PER_TAG } from "@aztec-labs/stdlib/interfaces/api-limit"
import type { LogResult, PrivateLogsQuery } from "@aztec-labs/stdlib/logs"
import { bytesToHex, getAddress, hexToBytes, type Hex } from "viem"
import {
  type AccountRecord,
  accountRecordEntries,
  backupPointerEntry,
  credentialListEntries,
  type RecoveryEntry,
  RecoveryEntryKind,
  type RecoveryKey,
  recoveryKey,
  RECOVERY_LOG_FIELDS,
} from "../../../src/services/recovery/recoveryEntries.js"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { classOnlyAddresses } from "../../../src/services/helpers/contractClasses.js"
import { bundledNoticeboard } from "../../../src/services/noticeboard/noticeboard.js"
import {
  MAX_LISTED_CREDENTIAL_IDS,
  openAccountRecord,
  openBackupPointer,
  openCredentialList,
  RECOVERY_LOG_PAGE_SIZE,
  RecoveryLogsOverflowError,
  recoveryPayloads,
} from "../../../src/services/recovery/recoveryNotices.js"

type Classes = Parameters<typeof recoveryPayloads>[1]
type Node = Parameters<typeof recoveryPayloads>[0]

/** What a reader holding `secret` opens of the logs under its tag. */
async function readOpened<T>(
  node: Node,
  classes: Classes,
  kind: RecoveryEntryKind,
  secret: Uint8Array,
  open: (key: RecoveryKey, payloads: Fr[][]) => T,
): Promise<T> {
  const key = await recoveryKey(kind, secret)
  return open(key, await recoveryPayloads(node, classes, key))
}
const readAccountRecord = (node: Node, classes: Classes, secret: Uint8Array) =>
  readOpened(node, classes, RecoveryEntryKind.AccountRecord, secret, openAccountRecord)
const readBackupPointer = (node: Node, classes: Classes, secret: Uint8Array) =>
  readOpened(node, classes, RecoveryEntryKind.BackupPointer, secret, openBackupPointer)
const readCredentialList = (node: Node, classes: Classes, nameHash: Hex) =>
  readOpened(
    node,
    classes,
    RecoveryEntryKind.CredentialList,
    hexToBytes(nameHash),
    openCredentialList,
  )

const bytes = (length: number, seed: number) =>
  Uint8Array.from({ length }, (_, i) => (i * 7 + seed) % 256)
const hex = (length: number, seed: number): Hex => bytesToHex(bytes(length, seed))
const masterSecret = bytes(32, 1)

const record = (sequence: bigint, keyCount: number): AccountRecord => ({
  sequence,
  rollupVersion: 1n,
  factory: getAddress("0x00000000000000000000000000000000000000aa"),
  tag: "alice",
  fee: 5n,
  keys: Array.from({ length: keyCount }, (_, i) => ({
    key: { qx: hex(32, i), qy: hex(32, i + 1) },
    metadata: hex(200, i + 2),
  })),
})

/** The node's log index for the Noticeboard's bundled address, paged as the node pages it. */
async function nodeWith(entries: RecoveryEntry[]) {
  const [address] = await classOnlyAddresses(bundledNoticeboard, DEFAULT_CONTRACTS.noticeboard)
  const byTag = new Map<string, LogResult[]>()
  for (const [i, entry] of entries.entries()) {
    const siloed = (await computeSiloedPrivateLogFirstField(address!, entry.tag)).toString()
    const logs = byTag.get(siloed) ?? []
    logs.push({
      logData: [new Fr(0n), ...entry.payload],
      blockNumber: i + 1,
      txIndexWithinBlock: 0,
      logIndexWithinTx: 0,
    } as unknown as LogResult)
    byTag.set(siloed, logs)
  }
  let pages = 0
  return {
    pages: () => pages,
    getPrivateLogsByTags: async (query: PrivateLogsQuery) => {
      pages++
      const limit = query.limitPerTag ?? 20
      return query.tags.map((tagQuery) => {
        const { tag, afterLog } =
          "tag" in tagQuery ? tagQuery : { tag: tagQuery, afterLog: undefined }
        const logs = byTag.get(tag.value.toString()) ?? []
        const from = afterLog ? logs.findIndex((log) => log.blockNumber > afterLog.blockNumber) : 0
        return from < 0 ? [] : logs.slice(from, from + limit)
      })
    },
  }
}

describe("recovery reads", () => {
  it("fills a log and pages a tag as the protocol does", () => {
    expect(RECOVERY_LOG_FIELDS).toBe(PRIVATE_LOG_CIPHERTEXT_LEN)
    expect(RECOVERY_LOG_PAGE_SIZE).toBe(MAX_LOGS_PER_TAG)
  })

  it("reads the newest whole record, past a page of older snapshots", async () => {
    const entries: RecoveryEntry[] = []
    for (let sequence = 1n; sequence <= 12n; sequence++) {
      entries.push(...(await accountRecordEntries(masterSecret, record(sequence, 2))))
    }
    const torn = await accountRecordEntries(masterSecret, record(99n, 2))
    entries.push(torn[0]!)
    entries.push(...(await accountRecordEntries(bytes(32, 2), record(100n, 1))))
    const node = await nodeWith(entries)
    expect(await readAccountRecord(node, bundledNoticeboard, masterSecret)).toEqual(record(12n, 2))
    expect(node.pages()).toBeGreaterThan(1)
  })

  it("reads the newest record past more logs than four pages hold", async () => {
    const entries: RecoveryEntry[] = []
    for (let sequence = 1n; entries.length <= 4 * MAX_LOGS_PER_TAG; sequence++) {
      entries.push(...(await accountRecordEntries(masterSecret, record(sequence, 2))))
    }
    const newest = record(1000n, 2)
    entries.push(...(await accountRecordEntries(masterSecret, newest)))
    const node = await nodeWith(entries)
    expect(await readAccountRecord(node, bundledNoticeboard, masterSecret)).toEqual(newest)
  })

  it("refuses a read whose logs never end rather than answer from part of them", async () => {
    const [entry] = await accountRecordEntries(masterSecret, record(1n, 1))
    const page = Array.from({ length: MAX_LOGS_PER_TAG }, (_, i) => ({
      logData: [new Fr(0n), ...entry!.payload],
      blockNumber: i + 1,
      txIndexWithinBlock: 0,
      logIndexWithinTx: 0,
    })) as unknown as LogResult[]
    const node = {
      getPrivateLogsByTags: async (query: PrivateLogsQuery) => query.tags.map(() => page),
    }
    await expect(readAccountRecord(node, bundledNoticeboard, masterSecret)).rejects.toBeInstanceOf(
      RecoveryLogsOverflowError,
    )
  })

  it("reads nothing where no record was written", async () => {
    const node = await nodeWith([])
    expect(await readAccountRecord(node, bundledNoticeboard, masterSecret)).toBeUndefined()
  })

  it("reads the newest pointer the backup's secret opens", async () => {
    const prf = bytes(32, 9)
    const account = getAddress("0x00000000000000000000000000000000000000bb")
    const key = { qx: hex(32, 5), qy: hex(32, 6) }
    const older = await backupPointerEntry(prf, { account, envelope: hex(62, 1), key })
    const newer = await backupPointerEntry(prf, { account, envelope: hex(62, 2), key })
    const node = await nodeWith([older, newer])
    expect(await readBackupPointer(node, bundledNoticeboard, prf)).toEqual({
      account,
      envelope: hex(62, 2),
      key,
    })
    expect(await readBackupPointer(node, bundledNoticeboard, bytes(32, 3))).toBeUndefined()
  })

  it("lists the oldest credential ids first, deduplicated and capped", async () => {
    const nameHash = hex(32, 4)
    const real = hex(64, 1)
    const junk = Array.from({ length: MAX_LISTED_CREDENTIAL_IDS }, (_, i) => hex(16, i + 10))
    const entries = [
      ...(await credentialListEntries(nameHash, [real])),
      ...(await credentialListEntries(nameHash, [real, ...junk])),
      ...(await credentialListEntries(hex(32, 5), [hex(16, 99)])),
    ]
    const listed = await readCredentialList(await nodeWith(entries), bundledNoticeboard, nameHash)
    expect(listed).toHaveLength(MAX_LISTED_CREDENTIAL_IDS)
    expect(listed[0]).toBe(real)
    expect(listed).toEqual([real, ...junk].slice(0, MAX_LISTED_CREDENTIAL_IDS))
  })

  it("lists a credential id longer than one log", async () => {
    const nameHash = hex(32, 4)
    const long = hex(1023, 1)
    const entries = await credentialListEntries(nameHash, [long, hex(128, 2)])
    const listed = await readCredentialList(await nodeWith(entries), bundledNoticeboard, nameHash)
    expect(listed).toEqual([hex(128, 2), long])
  })
})
