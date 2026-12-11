// @vitest-environment node
import { describe, expect, it } from "vitest"
import { LEDGER_NANO_X_AAGUID, ONEPASSWORD_AAGUID } from "@obsidion/core/constants"
import type { AuthKeyEntry } from "@obsidion/l1-contracts/account.js"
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
  type PasskeyFacts,
  type RecoveryEntry,
} from "@obsidion/sdk"
import { getAddress, hexToBytes, type Hex } from "viem"
import { composeWireNameHash } from "../../../src/core/services/wireDomain"
import {
  devicePasskeyFacts,
  recoverySecret,
  registrationRecoveryEntries,
  rotationRecoveryEntries,
} from "../../../src/engine/recovery/accountRecovery"
import { memoryStore } from "../../../src/engine/store/store"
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
  backupEligible?: boolean
  prfAaguid?: string
  securityKey?: boolean
  expectedKeys?: AuthKeyEntry[]
  facts?: (key: AuthKeyEntry["key"]) => PasskeyFacts | undefined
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
        ...(("prfAaguid" in over ? over.prfAaguid : LEDGER_NANO_X_AAGUID) && {
          prfAaguid: "prfAaguid" in over ? over.prfAaguid : LEDGER_NANO_X_AAGUID,
        }),
        securityKey: over.securityKey ?? true,
        ...(over.backupEligible !== undefined && { backupEligible: over.backupEligible }),
        ...(pointer && { pointer }),
        ...(over.nonDiscoverable && { nonDiscoverable: true }),
      },
    },
    rotation: {
      intent: { rollupVersion: ENV.rollupVersion } as never,
      nonce: over.nonce ?? NONCE,
      expectedKeys: over.expectedKeys ?? [ROOT],
      add: BACKUP,
    },
    env: { factory: ENV.factory, ensDomain: ENV.ensDomain },
    facts: over.facts ?? (() => undefined),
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

  it("names where each key it carries over lives, as the device's identity map records it", async () => {
    const stranger = {
      key: { qx: `0x${"d1".repeat(32)}` as Hex, qy: `0x${"d2".repeat(32)}` as Hex },
      metadata: "0x" as Hex,
    }
    const signUpKey = `${R1KEY.qx.slice(2)}${R1KEY.qy.slice(2)}`
    const page = {
      platform: {
        identityMap: {
          authenticatorFor: (map: string | null, pubkeyHex: string) =>
            map === "map" && pubkeyHex === signUpKey
              ? { prfAaguid: ONEPASSWORD_AAGUID, backupEligible: true }
              : undefined,
        },
      },
    } as never
    const device = memoryStore({ passkeyMap: "map" as string | null }).readonly
    const entries = await rotation({
      tag: "alice",
      expectedKeys: [ROOT, stranger],
      facts: (key) => devicePasskeyFacts(page, device, key),
    })
    const chunks = await opened(entries, RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
    expect(assembleAccountRecords(chunks.map((data) => decodeRecordChunk(data)!))[0]?.keys).toEqual(
      [
        {
          ...ROOT,
          facts: { aaguid: ONEPASSWORD_AAGUID, securityKey: false, backupEligible: true },
        },
        stranger,
        LEDGER_BACKUP,
      ],
    )
  })

  it("names whether the backup can sync, as its creation reported", async () => {
    const entries = await rotation({ tag: "alice", backupEligible: false })
    const chunks = await opened(entries, RecoveryEntryKind.AccountRecord, recoverySecret(MSK))
    expect(assembleAccountRecords(chunks.map((data) => decodeRecordChunk(data)!))[0]?.keys).toEqual(
      [ROOT, { ...LEDGER_BACKUP, facts: { ...LEDGER_BACKUP.facts, backupEligible: false } }],
    )
  })

  it("lists the credential id of a Ledger backup an older build saved with no flag", async () => {
    const entries = await rotation({ tag: "alice" })
    const nameHash = composeWireNameHash("alice", ENV.ensDomain)
    const [listed] = await opened(entries, RecoveryEntryKind.CredentialList, hexToBytes(nameHash))
    expect(decodeCredentialList(listed!)).toEqual([BACKUP.credentialId])
  })

  it.each([
    ["a security key", { securityKey: true }],
    ["a passkey that can't sync", { securityKey: false, backupEligible: false }],
  ])(
    "lists the credential id of %s an older build saved with no provider id and no flag",
    async (_, over) => {
      const entries = await rotation({ tag: "alice", prfAaguid: undefined, ...over })
      const nameHash = composeWireNameHash("alice", ENV.ensDomain)
      const [listed] = await opened(entries, RecoveryEntryKind.CredentialList, hexToBytes(nameHash))
      expect(decodeCredentialList(listed!)).toEqual([BACKUP.credentialId])
    },
  )

  it("lists no credential id for a synced passkey that withheld its provider id", async () => {
    const entries = await rotation({
      tag: "alice",
      prfAaguid: undefined,
      securityKey: false,
      backupEligible: true,
    })
    const nameHash = composeWireNameHash("alice", ENV.ensDomain)
    expect(await opened(entries, RecoveryEntryKind.CredentialList, hexToBytes(nameHash))).toEqual(
      [],
    )
  })

  it("lists no credential id when the backup's authenticator stores it", async () => {
    const entries = await rotation({ tag: "alice", pointer: true, prfAaguid: ONEPASSWORD_AAGUID })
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
