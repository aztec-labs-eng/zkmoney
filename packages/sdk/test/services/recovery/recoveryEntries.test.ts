import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { LEDGER_NANO_X_AAGUID, ONEPASSWORD_AAGUID, ZERO_AAGUID } from "@obsidion/core/constants"
import type { AuthKeyEntry } from "@obsidion/l1-contracts/account.js"
import { type Hex, bytesToHex, getAddress, hexToBytes } from "viem"
import {
  type AccountRecord,
  accountRecordEntries,
  assembleAccountRecords,
  backupPointerEntry,
  credentialListEntries,
  credentialListIds,
  decodeAccountRecord,
  decodeBackupPointer,
  decodeCredentialList,
  decodeRecordChunk,
  encodeAccountRecord,
  MAX_RECORD_CHUNKS,
  openRecoveryPayload,
  RecoveryEntryKind,
  recoveryEntryFromHex,
  recoveryEntryToHex,
  recoveryKey,
} from "../../../src/services/recovery/recoveryEntries.js"

const bytes = (length: number, seed: number) =>
  Uint8Array.from({ length }, (_, i) => (i * 7 + seed) % 256)
const hex = (length: number, seed: number): Hex => bytesToHex(bytes(length, seed))
const masterSecret = bytes(32, 1)

// Each kind's tag under `masterSecret`, recorded when the separators were frozen.
const PINNED_TAGS = [
  "0x01de5c98caabebfb8f7a93eb2b196d7458d1aef0cae05fe0ac6f58c95a004574",
  "0x246a5a949da41d64032ac65752eb4da83df8749a9f3a9cb38c3f191bbddb5ebc",
  "0x1b7e7b0911af6c4ae93dc9407fbb0f5a0075e7ec73b302129cd49decaa19445e",
]

const authKey = (seed: number, metadataBytes: number): AuthKeyEntry => ({
  key: { qx: hex(32, seed), qy: hex(32, seed + 1) },
  metadata: hex(metadataBytes, seed + 2),
})

const record = (keys: AuthKeyEntry[], salt?: Hex): AccountRecord => ({
  sequence: 1_764_590_000_000n,
  rollupVersion: 2_934_017_423n,
  factory: getAddress("0x00000000000000000000000000000000000000aa"),
  tag: "alice",
  fee: 5_000_000n,
  ...(salt ? { salt } : {}),
  keys,
})

async function chunksOf(entries: { payload: Fr[] }[], secret = masterSecret) {
  const key = await recoveryKey(RecoveryEntryKind.AccountRecord, secret)
  return entries.map((entry) => decodeRecordChunk(openRecoveryPayload(key, entry.payload)!)!)
}

describe("recovery keys", () => {
  it("pins each kind's tag, so a separator change fails here before it strands an entry", async () => {
    const tags = await Promise.all(
      [
        RecoveryEntryKind.AccountRecord,
        RecoveryEntryKind.BackupPointer,
        RecoveryEntryKind.CredentialList,
      ].map(async (kind) => (await recoveryKey(kind, masterSecret)).tag.toString()),
    )
    expect(tags).toEqual(PINNED_TAGS)
  })

  it("separates the kinds under one secret", async () => {
    const record = await recoveryKey(RecoveryEntryKind.AccountRecord, masterSecret)
    const pointer = await recoveryKey(RecoveryEntryKind.BackupPointer, masterSecret)
    expect(record.tag.equals(pointer.tag)).toBe(false)
    expect(bytesToHex(record.cipherKey)).not.toEqual(bytesToHex(pointer.cipherKey))
  })
})

describe("account record", () => {
  it("round-trips a sign-up and a backup passkey across its chunks", async () => {
    const written = record([authKey(1, 128), authKey(9, 33 + 62 + 128)], hex(32, 4))
    const entries = await accountRecordEntries(masterSecret, written)
    expect(entries.length).toBe(2)
    expect(entries.every((entry) => entry.payload.length === 15)).toBe(true)
    expect(assembleAccountRecords(await chunksOf(entries))).toEqual([written])
  })

  it("seals the same record to the same logs, so a rebuilt broadcast writes what the first one did", async () => {
    const written = record([authKey(1, 128), authKey(9, 33 + 62 + 128)], hex(32, 4))
    const hexOf = async (r: AccountRecord) =>
      (await accountRecordEntries(masterSecret, r)).map(recoveryEntryToHex)
    const first = await hexOf(written)
    expect(await hexOf(written)).toEqual(first)
    const next = await hexOf({ ...written, sequence: written.sequence + 1n })
    expect(next.some((entry) => first.includes(entry))).toBe(false)
  })

  it("fits a sign-up passkey alone in one log", async () => {
    const written = record([authKey(1, 64)])
    const entries = await accountRecordEntries(masterSecret, written)
    expect(entries.length).toBe(1)
    expect(assembleAccountRecords(await chunksOf(entries))).toEqual([written])
  })

  it("carries a full passkey set and refuses a record past its chunks", async () => {
    const full = record(Array.from({ length: 8 }, (_, i) => authKey(i * 3, 33 + 62 + 128)))
    const entries = await accountRecordEntries(masterSecret, full)
    expect(entries.length).toBeLessThanOrEqual(MAX_RECORD_CHUNKS)
    expect(assembleAccountRecords(await chunksOf(entries))).toEqual([full])

    const tooLong = record(Array.from({ length: 16 }, (_, i) => authKey(i, 1000)))
    await expect(accountRecordEntries(masterSecret, tooLong)).rejects.toThrow(/at most/)
  })

  it("assembles only whole snapshots, keeping the first copy of a repeated chunk", async () => {
    const first = record([authKey(1, 128), authKey(9, 223)])
    const second = { ...first, sequence: first.sequence + 1n }
    const [a0, a1] = await chunksOf(await accountRecordEntries(masterSecret, first))
    const [b0, b1] = await chunksOf(await accountRecordEntries(masterSecret, second))
    expect(assembleAccountRecords([a0!, b1!])).toEqual([])
    expect(assembleAccountRecords([a0!, b1!, a0!, b0!, a1!])).toEqual([second, first])
    const forged = { ...a1!, count: 3 }
    expect(assembleAccountRecords([a0!, forged])).toEqual([])
  })

  it("opens nothing under another secret, and nothing changed after sealing", async () => {
    const [entry] = await accountRecordEntries(masterSecret, record([authKey(1, 32)]))
    const other = await recoveryKey(RecoveryEntryKind.AccountRecord, bytes(32, 2))
    expect(openRecoveryPayload(other, entry!.payload)).toBeUndefined()
    const own = await recoveryKey(RecoveryEntryKind.AccountRecord, masterSecret)
    for (const i of [0, 7, 14]) {
      const tampered = [...entry!.payload]
      tampered[i] = tampered[i]!.add(new Fr(1))
      expect(openRecoveryPayload(own, tampered)).toBeUndefined()
    }
  })

  it("round-trips a ticket sign-up's signed terms and the link that funds it", async () => {
    const written: AccountRecord = {
      ...record([authKey(1, 128), authKey(9, 33 + 62 + 128)], hex(32, 4)),
      terms: {
        deadline: 1_764_600_000,
        signed: { minDeposit: 0n, reduced: true },
        paylink: { id: hex(32, 5), deposit: false },
      },
    }
    const entries = await accountRecordEntries(masterSecret, written)
    expect(assembleAccountRecords(await chunksOf(entries))).toEqual([written])
  })

  it("round-trips a link that pays the quoted deposit, and terms the deployment's schedule priced", async () => {
    const keys = [authKey(1, 64)]
    for (const terms of [
      {
        deadline: 1_764_600_000,
        signed: { minDeposit: 20_000_000n, reduced: false },
        paylink: { id: hex(32, 5), deposit: true },
      },
      { deadline: 0 },
    ]) {
      const written = { ...record(keys, hex(32, 4)), terms }
      const entries = await accountRecordEntries(masterSecret, written)
      expect(assembleAccountRecords(await chunksOf(entries))).toEqual([written])
    }
  })

  it("decodes a record written before terms, with none", () => {
    // A sign-up passkey with an 8-byte credential id and a salt, as the layout without terms wrote it.
    const old = hexToBytes(
      "0x06019ad9c2978004aee18d8f00000000000000000000000000000000000000aa05616c696365034c4b4001040b121920272e353c434a51585f666d747b828990979ea5acb3bac1c8cfd6dd0101080f161d242b323940474e555c636a71787f868d949ba2a9b0b7bec5ccd3da020910171e252c333a41484f565d646b727980878e959ca3aab1b8bfc6cdd4db0008030a11181f262d34",
    )
    expect(decodeAccountRecord(old)).toEqual(
      record([{ key: { qx: hex(32, 1), qy: hex(32, 2) }, metadata: hex(8, 3) }], hex(32, 4)),
    )
  })

  it("round-trips where each passkey lives: a password manager's and a security key's", async () => {
    const onePassword = {
      ...authKey(1, 64),
      facts: {
        aaguid: ONEPASSWORD_AAGUID,
        securityKey: false,
        backupEligible: true,
      },
    }
    const ledger = {
      ...authKey(9, 33 + 62 + 128),
      facts: {
        aaguid: LEDGER_NANO_X_AAGUID,
        securityKey: true,
        backupEligible: false,
      },
    }
    const written = record([onePassword, ledger], hex(32, 4))
    const entries = await accountRecordEntries(masterSecret, written)
    expect(assembleAccountRecords(await chunksOf(entries))).toEqual([written])
  })

  it("round-trips iCloud's zero AAGUID, an absent one and an unknown backup flag", async () => {
    const written = record(
      [
        {
          ...authKey(1, 64),
          facts: {
            aaguid: ZERO_AAGUID,
            securityKey: false,
            backupEligible: true,
          },
        },
        { ...authKey(5, 64), facts: { securityKey: false } },
        authKey(9, 64),
      ],
      hex(32, 4),
    )
    const entries = await accountRecordEntries(masterSecret, written)
    expect(assembleAccountRecords(await chunksOf(entries))).toEqual([written])
  })

  it("decodes a record written with terms and before each passkey's facts, with none", () => {
    const old = hexToBytes(
      "0x06019ad9c2978004aee18d8f00000000000000000000000000000000000000aa05616c696365034c4b4001040b121920272e353c434a51585f666d747b828990979ea5acb3bac1c8cfd6dd0101080f161d242b323940474e555c636a71787f868d949ba2a9b0b7bec5ccd3da020910171e252c333a41484f565d646b727980878e959ca3aab1b8bfc6cdd4db0008030a11181f262d340704692da8c0000430786162",
    )
    expect(decodeAccountRecord(old)).toEqual({
      ...record([{ key: { qx: hex(32, 1), qy: hex(32, 2) }, metadata: hex(8, 3) }], hex(32, 4)),
      terms: {
        deadline: 1_764_600_000,
        signed: { minDeposit: 0n, reduced: true },
        paylink: { id: "0xab", deposit: false },
      },
    })
  })

  it("refuses a passkey's facts that name a part they do not carry, or a part it does not know", () => {
    const withFacts = (flags: number, aaguid = 0) => {
      const body = encodeAccountRecord(record([authKey(1, 8)]))
      const lengthAt = body.length - 8 - 2
      body[lengthAt] = body[lengthAt]! | 0x80
      return Uint8Array.from([...body, flags, ...Array<number>(aaguid).fill(7)])
    }
    expect(decodeAccountRecord(withFacts(1 | 2 | 4))?.keys[0]?.facts).toEqual({
      securityKey: true,
      backupEligible: true,
    })
    expect(decodeAccountRecord(withFacts(4))).toBeUndefined()
    expect(decodeAccountRecord(withFacts(8 | 16, 16))).toBeUndefined()
    expect(decodeAccountRecord(withFacts(32))).toBeUndefined()
  })

  it("refuses terms that name a part they do not carry, or a part it does not know", () => {
    const body = (flags: number) =>
      Uint8Array.from([
        ...encodeAccountRecord(record([authKey(1, 8)])),
        flags,
        ...[1, 1],
        ...(flags & 1 ? [1, 1] : []),
      ])
    expect(decodeAccountRecord(body(1))?.terms).toEqual({
      deadline: 1,
      signed: { minDeposit: 1n, reduced: false },
    })
    expect(decodeAccountRecord(body(2))).toBeUndefined()
    expect(decodeAccountRecord(body(8))).toBeUndefined()
    expect(decodeAccountRecord(body(16))).toBeUndefined()
  })
})

const BACKUP_KEY = { qx: hex(32, 6), qy: hex(32, 7) }

describe("backup pointer", () => {
  it("round-trips the account, envelope and key under the backup's secret", async () => {
    const prf = bytes(32, 5)
    const pointer = {
      account: getAddress("0x00000000000000000000000000000000000000bb"),
      envelope: hex(62, 3),
      key: BACKUP_KEY,
    }
    const entry = await backupPointerEntry(prf, pointer)
    const key = await recoveryKey(RecoveryEntryKind.BackupPointer, prf)
    expect(decodeBackupPointer(openRecoveryPayload(key, entry.payload)!)).toEqual(pointer)
  })

  it("opens after a round trip through its stored hex", async () => {
    const prf = bytes(32, 5)
    const pointer = {
      account: getAddress("0x00000000000000000000000000000000000000bb"),
      envelope: hex(62, 3),
      key: BACKUP_KEY,
    }
    const stored = recoveryEntryToHex(await backupPointerEntry(prf, pointer))
    const entry = recoveryEntryFromHex(stored)
    const key = await recoveryKey(RecoveryEntryKind.BackupPointer, prf)
    expect(entry.tag.equals(key.tag)).toBe(true)
    expect(decodeBackupPointer(openRecoveryPayload(key, entry.payload)!)).toEqual(pointer)
    expect(() => recoveryEntryFromHex(stored.slice(0, -2) as Hex)).toThrow()
  })

  it("refuses an envelope of another length", async () => {
    await expect(
      backupPointerEntry(bytes(32, 5), {
        account: "0x00000000000000000000000000000000000000bb",
        envelope: hex(61, 3),
        key: BACKUP_KEY,
      }),
    ).rejects.toThrow()
  })
})

describe("credential list", () => {
  it("packs ids into as few logs as hold them, in order", async () => {
    const nameHash = hex(32, 8)
    const ids = [hex(200, 1), hex(128, 2), hex(200, 3), hex(16, 4)]
    const entries = await credentialListEntries(nameHash, ids)
    expect(entries.length).toBe(2)
    const key = await recoveryKey(RecoveryEntryKind.CredentialList, bytes(32, 8))
    expect(
      entries.flatMap((entry) => decodeCredentialList(openRecoveryPayload(key, entry.payload)!)!),
    ).toEqual(ids)
  })

  it("splits an id longer than one log across logs and joins it back", async () => {
    const nameHash = hex(32, 8)
    const long = hex(1023, 6)
    const entries = await credentialListEntries(nameHash, [long, hex(128, 2)])
    expect(entries.length).toBe(3)
    const key = await recoveryKey(RecoveryEntryKind.CredentialList, bytes(32, 8))
    const logs = entries.map((entry) => openRecoveryPayload(key, entry.payload)!)
    expect(credentialListIds(logs)).toEqual([hex(128, 2), long])
    expect(credentialListIds([...logs].reverse())).toContain(long)
    expect(credentialListIds(logs.slice(0, 2))).toEqual([hex(128, 2)])
  })

  it("drops a split id whose joined bytes do not match its digest", async () => {
    const nameHash = hex(32, 8)
    const key = await recoveryKey(RecoveryEntryKind.CredentialList, bytes(32, 8))
    const open = async (id: Hex) =>
      (await credentialListEntries(nameHash, [id])).map(
        (entry) => openRecoveryPayload(key, entry.payload)!,
      )
    const [first, ...rest] = await open(hex(1023, 6))
    const [forged] = await open(hex(1023, 7))
    forged!.set(first!.subarray(1, 9), 1)
    expect(credentialListIds([forged!, ...rest])).toEqual([])
  })
})
