// @vitest-environment node
import type { BackupKeyCreation } from "@obsidion/core/types"
import {
  createBackupRotations,
  loadRecords,
  memoryBackend,
  openDatabase,
  openMasterKey,
  pubkeyToR1KeyArg,
  recoverySecret,
  sealMasterKey,
  type MemoryBackend,
} from "@obsidion/front-core/headless"
import {
  backupPointerEntry,
  decodeBackupPointer,
  deriveMskFromPrfOutput,
  openRecoveryPayload,
  recoveryEntryFromHex,
  RecoveryEntryKind,
  recoveryKey,
} from "@obsidion/sdk"
import type { Address } from "viem"
import { describe, expect, it } from "vitest"
import {
  startBackupAdd,
  type BackupAddDeps,
} from "../../../src/flows/backupPasskey/backupPasskeyAdd"

const OWNER = `0x${"11".repeat(20)}` as Address
const MASTER_KEY = new Uint8Array(32).fill(7)
const PRF = new Uint8Array(32).fill(1)
const HANDLE = new TextEncoder().encode("brave-otter-42")

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const base64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")

/** A backup passkey as the front's creation hands it over, with a fresh copy of its PRF output. */
const creation = (): BackupKeyCreation => ({
  created: {
    credentialId: "backup-credential",
    pubkey: new Uint8Array(64).fill(0xbb),
    userHandle: HANDLE,
    transports: ["internal"],
  },
  slot: "first",
  prfOutput: new Uint8Array(PRF),
  securityKey: false,
})

/**
 * An add over an in-memory store whose creation hands over `creation` and reports the attempt once
 * its save settles, as the front's does.
 */
function makeAddDeps(
  opts: { seal?: BackupAddDeps["seal"]; backend?: MemoryBackend; upgradeUnfinished?: boolean } = {},
) {
  const backend = opts.backend ?? memoryBackend()
  const store = createBackupRotations({ db: openDatabase(backend), now: () => 0 })
  const handed: BackupKeyCreation[] = []
  const outcomes: ("succeeded" | "failed")[] = []
  let now = 1_000
  const deps: BackupAddDeps = {
    owner: OWNER,
    masterKey: () => new Uint8Array(MASTER_KEY),
    create: async (save) => {
      const made = creation()
      handed.push(made)
      try {
        const result = await save(made)
        outcomes.push("succeeded")
        return result
      } catch (err) {
        outcomes.push("failed")
        throw err
      }
    },
    passkey: { base64Url },
    store,
    upgradeUnfinished: () => opts.upgradeUnfinished ?? false,
    seal: opts.seal ?? sealMasterKey,
    sealPointer: backupPointerEntry,
    now: () => ++now,
    attemptId: () => "attempt-1",
  }
  return { deps, store, backend, handed, outcomes }
}

describe("starting a backup add", () => {
  it("creates the backup, seals the master key under its PRF and saves the attempt", async () => {
    const { deps, store, handed, outcomes } = makeAddDeps()
    const record = await startBackupAdd(deps)
    expect(record.phase).toBe("created")
    expect(record.owner).toBe(OWNER)
    expect(handed).toHaveLength(1)
    expect(record.backup.credentialId).toBe("backup-credential")
    expect(record.backup.pubkeyHex).toBe("bb".repeat(64))
    const opened = await openMasterKey({
      envelope: Buffer.from(record.backup.envelopeHex!, "hex"),
      prf: { first: PRF },
      account: OWNER,
      credentialId: record.backup.credentialId,
    })
    expect(hex(opened)).toBe(hex(MASTER_KEY))
    expect(record.backup.userHandle).toBe(base64Url(HANDLE))
    expect(record.backup.transports).toEqual(["internal"])
    expect((await store.get(OWNER))?.attemptId).toBe("attempt-1")
    expect(outcomes).toEqual(["succeeded"])
  })

  it("seals a recovery pointer to the envelope under the backup's sign-in candidate, kept across a reload", async () => {
    const { deps, backend } = makeAddDeps()
    const record = await startBackupAdd(deps)
    const reloaded = await createBackupRotations({ db: openDatabase(backend), now: () => 0 }).get(
      OWNER,
    )
    const pointer = recoveryEntryFromHex(reloaded!.backup.pointer!)
    const key = await recoveryKey(
      RecoveryEntryKind.BackupPointer,
      recoverySecret(deriveMskFromPrfOutput(PRF)),
    )
    expect(pointer.tag.equals(key.tag)).toBe(true)
    expect(decodeBackupPointer(openRecoveryPayload(key, pointer.payload)!)).toEqual({
      account: OWNER,
      envelope: `0x${record.backup.envelopeHex}`,
      key: pubkeyToR1KeyArg(record.backup.pubkeyHex),
    })
  })

  it("refuses a second attempt while one is saved, and leaves the saved one as it is", async () => {
    const { deps, store } = makeAddDeps()
    const first = await startBackupAdd(deps)
    deps.attemptId = () => "attempt-2"
    const refused = await startBackupAdd(deps).catch((err: unknown) => err)
    expect(refused).toMatchObject({
      code: "backupPasskey.passkeyLeftover",
      cause: expect.objectContaining({ code: "backupPasskey.attemptPending" }),
    })
    const kept = await store.get(OWNER)
    expect(kept?.attemptId).toBe("attempt-1")
    expect(kept?.backup.credentialId).toBe(first.backup.credentialId)
  })

  it("refuses to start while an upgrade run has yet to finish, before any prompt", async () => {
    const { deps, store, outcomes } = makeAddDeps({ upgradeUnfinished: true })
    await expect(startBackupAdd(deps)).rejects.toMatchObject({
      code: "backupPasskey.upgradeUnfinished",
    })
    expect(outcomes).toEqual([])
    expect(await store.get(OWNER)).toBeNull()
  })

  it("an add ended before its insert writes nothing", async () => {
    const abort = new AbortController()
    const { deps, store, backend } = makeAddDeps()
    await loadRecords(store.view)
    const read = deps.masterKey
    deps.masterKey = () => {
      abort.abort()
      return read()
    }
    let writes = 0
    const apply = backend.apply
    backend.apply = async (ops) => {
      writes++
      return apply(ops)
    }
    await expect(startBackupAdd(deps, abort.signal)).rejects.toThrow()
    backend.apply = apply
    expect(writes).toBe(0)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("an add ended while its record was being written drops that record", async () => {
    const abort = new AbortController()
    const { deps, store, backend, outcomes } = makeAddDeps()
    await store.ready
    const apply = backend.apply
    backend.apply = async (ops) => {
      abort.abort()
      return apply(ops)
    }
    await expect(startBackupAdd(deps, abort.signal)).rejects.toMatchObject({
      code: "backupPasskey.passkeyLeftover",
    })
    backend.apply = apply
    expect(await store.get(OWNER)).toBeNull()
    expect(outcomes).toEqual(["failed"])
  })

  it("zeroes the PRF output and its master key copy once the key is sealed", async () => {
    const { deps, handed } = makeAddDeps()
    const copies: Uint8Array[] = []
    const read = deps.masterKey
    deps.masterKey = () => {
      const copy = read()
      copies.push(copy)
      return copy
    }
    await startBackupAdd(deps)
    expect(handed[0].prfOutput.every((b) => b === 0)).toBe(true)
    expect(copies).toHaveLength(1)
    expect(copies[0].every((b) => b === 0)).toBe(true)
    expect(MASTER_KEY.every((b) => b === 7)).toBe(true)
  })

  it("zeroes the PRF output when sealing fails", async () => {
    const broke = new Error("seal broke")
    const { deps, store, handed } = makeAddDeps({
      seal: async () => {
        throw broke
      },
    })
    const failed = await startBackupAdd(deps).catch((err: unknown) => err)
    expect(failed).toMatchObject({ code: "backupPasskey.passkeyLeftover", cause: broke })
    await expect(startBackupAdd(deps)).rejects.toMatchObject({
      code: "backupPasskey.passkeyLeftover",
    })
    expect(handed[0].prfOutput.every((b) => b === 0)).toBe(true)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("zeroes the PRF output when the master key cannot be read", async () => {
    const { deps, store, handed } = makeAddDeps()
    const locked = new Error("locked")
    deps.masterKey = () => {
      throw locked
    }
    await expect(startBackupAdd(deps)).rejects.toMatchObject({
      code: "backupPasskey.passkeyLeftover",
      cause: locked,
    })
    expect(handed[0].prfOutput.every((b) => b === 0)).toBe(true)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("a write the database refuses ends the attempt", async () => {
    const { deps, store, backend, outcomes } = makeAddDeps()
    await store.ready
    backend.failing.commits = true
    await expect(startBackupAdd(deps)).rejects.toMatchObject({
      code: "backupPasskey.passkeyLeftover",
    })
    backend.failing.commits = false
    expect(await store.get(OWNER)).toBeNull()
    expect(outcomes).toEqual(["failed"])
  })

  it("refuses to start over a saved record that does not read, never reading it as none", async () => {
    const backend = memoryBackend()
    const key = `acct/backupRotations/${OWNER.toLowerCase()}`
    backend.entries.set(key, JSON.stringify({ owner: OWNER, phase: "typo" }))
    const { deps, store, outcomes } = makeAddDeps({ backend })
    await expect(startBackupAdd(deps)).rejects.toThrow()
    expect(store.view.get().failed).toBe(true)
    expect(outcomes).toEqual(["failed"])
    expect(backend.entries.get(key)).toBe(JSON.stringify({ owner: OWNER, phase: "typo" }))
  })
})
