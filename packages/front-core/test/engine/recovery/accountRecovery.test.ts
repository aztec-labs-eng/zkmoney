// @vitest-environment node
import { describe, expect, it } from "vitest"
import { LEDGER_NANO_X_AAGUID } from "@obsidion/core/constants"
import {
  assembleAccountRecords,
  openAccountRecord,
  backupKeyEntry,
  backupPointerEntry,
  decodeBackupPointer,
  decodeCredentialList,
  decodeRecordChunk,
  openRecoveryPayload,
  recoveryEntryToHex,
  recoveryKey,
  RecoveryEntryKind,
  type RecoveryEntry,
} from "@obsidion/sdk"
import { getAddress, hexToBytes, type Hex } from "viem"
import { composeWireNameHash } from "../../../src/core/services/wireDomain"
import {
  recoverySecret,
  registrationRecoveryEntries,
  rotationRecoveryEntries,
} from "../../../src/engine/recovery/accountRecovery"
import { BACKUP, ENV, MSK, OWNER, R1KEY } from "../../oxide/oxideRegistrationFakes"

const PRF = new Uint8Array(32).fill(7)
const ROOT = { key: R1KEY, metadata: "0x0134" as Hex }
/** The backup as the rotation's record writes it: on a Ledger, as its creation reported. */
const LEDGER_BACKUP = {
  ...backupKeyEntry(BACKUP),
  facts: { aaguid: LEDGER_NANO_X_AAGUID, securityKey: true },
}
const CREATED_AT = 1_764_590_000_000
/** The account nonce the rotation was signed at: it moves the account to the next one. */
const NONCE = 2n

async function rotation(over: {
  nonDiscoverable?: true
  pointer?: boolean
  tag?: string
  nonce?: bigint
  createdAt?: number
}) {
  const pointer = over.pointer
    ? recoveryEntryToHex(
        await backupPointerEntry(PRF, {
          account: OWNER,
          envelope: BACKUP.envelope,
          key: BACKUP.pubkey,
        }),
      )
    : undefined
  return rotationRecoveryEntries({
    masterSecret: MSK,
    record: {
      createdAt: over.createdAt ?? CREATED_AT,
      backup: {
        credentialId: "backup",
        pubkeyHex: "00",
        userHandle: "aGFuZGxl",
        prfSlot: 0 as never,
        prfAaguid: LEDGER_NANO_X_AAGUID,
        securityKey: true,
        ...(pointer && { pointer }),
        ...(over.nonDiscoverable && { nonDiscoverable: true }),
      },
    },
    rotation: {
      intent: { rollupVersion: ENV.rollupVersion } as never,
      nonce: over.nonce ?? NONCE,
      expectedKeys: [ROOT],
      add: BACKUP,
    },
    env: { factory: ENV.factory, ensDomain: ENV.ensDomain },
    ...(over.tag && { tag: over.tag }),
  })
}

async function opened(entries: RecoveryEntry[], kind: RecoveryEntryKind, secret: Uint8Array) {
  const key = await recoveryKey(kind, secret)
  return entries
    .filter((entry) => entry.tag.equals(key.tag))
    .map((entry) => openRecoveryPayload(key, entry.payload)!)
}

describe("rotationRecoveryEntries", () => {
  it("writes the two-key set, the backup's pointer and its credential id under the tag", async () => {
    const entries = await rotation({ tag: "alice", pointer: true, nonDiscoverable: true })
    const chunks = await opened(entries, RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
    expect(assembleAccountRecords(chunks.map((data) => decodeRecordChunk(data)!))).toEqual([
      {
        sequence: ((NONCE + 1n) << 64n) | BigInt(CREATED_AT),
        rollupVersion: ENV.rollupVersion,
        factory: getAddress(ENV.factory),
        tag: "alice",
        fee: 0n,
        keys: [ROOT, LEDGER_BACKUP],
      },
    ])
    const [pointer] = await opened(entries, RecoveryEntryKind.BackupPointer, PRF)
    expect(decodeBackupPointer(pointer!)).toEqual({
      account: getAddress(OWNER),
      envelope: BACKUP.envelope,
      key: BACKUP.pubkey,
    })
    const nameHash = composeWireNameHash("alice", ENV.ensDomain)
    const [listed] = await opened(entries, RecoveryEntryKind.CredentialList, hexToBytes(nameHash))
    expect(decodeCredentialList(listed!)).toEqual([BACKUP.credentialId])
  })

  it("lists no credential id when the backup's authenticator stores it", async () => {
    const entries = await rotation({ tag: "alice", pointer: true })
    const nameHash = composeWireNameHash("alice", ENV.ensDomain)
    expect(await opened(entries, RecoveryEntryKind.CredentialList, hexToBytes(nameHash))).toEqual(
      [],
    )
    expect(await opened(entries, RecoveryEntryKind.BackupPointer, PRF)).toHaveLength(1)
  })

  it("writes only the pointer for an account with no tag", async () => {
    const entries = await rotation({ pointer: true, nonDiscoverable: true })
    expect(entries).toHaveLength(1)
    expect(await opened(entries, RecoveryEntryKind.BackupPointer, PRF)).toHaveLength(1)
    expect(await rotation({})).toEqual([])
  })
})

describe("the account record's order", () => {
  const newest = async (entries: RecoveryEntry[]) => {
    const key = await recoveryKey(RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
    const payloads = entries.filter((e) => e.tag.equals(key.tag)).map((e) => e.payload)
    return openAccountRecord(key, payloads)
  }

  it("a rotation outranks the registration even when its device's clock runs behind", async () => {
    const registered = await registrationRecoveryEntries({
      masterSecret: MSK,
      record: {
        tag: "alice",
        nameHash: composeWireNameHash("alice", ENV.ensDomain),
        fee: "0",
        startTime: CREATED_AT + 3_600_000,
      },
      env: ENV,
      keys: [ROOT],
      facts: () => undefined,
      salt: `0x${"11".repeat(32)}`,
    })
    const rotated = await rotation({ tag: "alice", nonce: 0n })
    expect((await newest([...registered, ...rotated]))?.keys).toEqual([ROOT, LEDGER_BACKUP])
  })

  it("a later rotation outranks an earlier one built on a clock that ran ahead", async () => {
    const earlier = await rotation({ tag: "alice", nonce: 1n, createdAt: CREATED_AT + 60_000 })
    const later = await rotation({ tag: "alice", nonce: 2n })
    expect((await newest([...later, ...earlier]))?.sequence).toBe((3n << 64n) | BigInt(CREATED_AT))
  })
})
