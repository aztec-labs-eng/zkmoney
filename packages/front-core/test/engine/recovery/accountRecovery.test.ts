// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  assembleAccountRecords,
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
  rotationRecoveryEntries,
} from "../../../src/engine/recovery/accountRecovery"
import { BACKUP, ENV, MSK, OWNER, R1KEY } from "../../oxide/oxideRegistrationFakes"

const PRF = new Uint8Array(32).fill(7)
const ROOT = { key: R1KEY, metadata: "0x0134" as Hex }
const CREATED_AT = 1_764_590_000_000

async function rotation(over: { nonDiscoverable?: true; pointer?: boolean; tag?: string }) {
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
      createdAt: CREATED_AT,
      backup: {
        credentialId: "backup",
        pubkeyHex: "00",
        userHandle: "aGFuZGxl",
        prfSlot: 0 as never,
        securityKey: false,
        ...(pointer && { pointer }),
        ...(over.nonDiscoverable && { nonDiscoverable: true }),
      },
    },
    rotation: {
      intent: { rollupVersion: ENV.rollupVersion } as never,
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
        sequence: BigInt(CREATED_AT),
        rollupVersion: ENV.rollupVersion,
        factory: getAddress(ENV.factory),
        tag: "alice",
        fee: 0n,
        keys: [ROOT, backupKeyEntry(BACKUP)],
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
