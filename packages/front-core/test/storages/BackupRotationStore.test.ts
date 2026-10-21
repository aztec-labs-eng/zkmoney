import { describe, expect, it } from "vitest"
import {
  BACKUP_ROTATION_STORAGE_KEY,
  BackupRotationStore,
  BackupRotationUnreadableError,
  type BackupRotationRecord,
  type IStorageAdapter,
} from "../../src/index.js"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const OWNER = "0xAbCdEf0000000000000000000000000000001234"

const record = (over: Partial<BackupRotationRecord> = {}): BackupRotationRecord => ({
  owner: OWNER,
  attemptId: "attempt-1",
  phase: "created",
  backup: {
    credentialId: "backup-credential",
    pubkeyHex: "ab".repeat(64),
    envelopeHex: "01".repeat(62),
    userHandle: "YnJhdmUtb3R0ZXI",
    prfSlot: "first",
    securityKey: false,
  },
  plan: { address: "0x22", fundingAmount: "2000", credited: "1400", approvals: 1, moves: 2 },
  approval: { operation: "0x01", signature: "0x02" },
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

const blob = (key: string, value: unknown) => JSON.stringify({ [key]: value })

class FailingStorage extends InMemoryStorageAdapter {
  override async setItem(): Promise<void> {
    throw new Error("disk full")
  }
}

class FlakyStorage extends InMemoryStorageAdapter {
  unreadable = false
  refuseWrites = false
  override async getItem(key: string): Promise<string | null> {
    if (this.unreadable) throw new Error("locked")
    return super.getItem(key)
  }
  override async setItem(key: string, value: string): Promise<void> {
    if (this.refuseWrites) throw new Error("disk full")
    return super.setItem(key, value)
  }
}

describe("BackupRotationStore", () => {
  it("keeps one record per owner, whatever the owner's case", async () => {
    const storage: IStorageAdapter = new InMemoryStorageAdapter()
    const store = new BackupRotationStore(storage)
    await store.put(record())
    await store.put(record({ phase: "signed", owner: OWNER.toLowerCase() }))
    expect((await store.get(OWNER.toUpperCase().replace("0X", "0x")))?.phase).toBe("signed")
    expect(await store.list()).toHaveLength(1)
    await store.remove(OWNER)
    expect(await store.get(OWNER)).toBeNull()
  })

  it("reads a saved record back after a reload", async () => {
    const storage = new InMemoryStorageAdapter()
    await new BackupRotationStore(storage).put(record({ phase: "published" }))
    const reloaded = new BackupRotationStore(storage)
    expect((await reloaded.get(OWNER))?.phase).toBe("published")
    expect(await storage.getItem(BACKUP_ROTATION_STORAGE_KEY)).toContain("published")
  })

  it("rejects a write storage refuses, so nothing acts on an unsaved record", async () => {
    const store = new BackupRotationStore(new FailingStorage())
    await expect(store.put(record())).rejects.toThrow("disk full")
    expect(await store.get(OWNER)).toBeNull()
  })

  it("fails closed while storage cannot be read, and serves the saved record once it can", async () => {
    const storage = new FlakyStorage()
    await new BackupRotationStore(storage).put(record({ phase: "published" }))
    storage.unreadable = true
    const store = new BackupRotationStore(storage)
    await expect(store.get(OWNER)).rejects.toThrow(BackupRotationUnreadableError)
    await expect(store.list()).rejects.toThrow(BackupRotationUnreadableError)
    await expect(store.put(record())).rejects.toThrow(BackupRotationUnreadableError)
    storage.unreadable = false
    expect((await store.get(OWNER))?.phase).toBe("published")
  })

  it("fails closed over saved records that do not parse, and keeps them", async () => {
    const storage = new InMemoryStorageAdapter()
    const truncated = '{"0x11": {"owner": "0x11", "attemptId": "a'
    await storage.setItem(BACKUP_ROTATION_STORAGE_KEY, truncated)
    const store = new BackupRotationStore(storage)
    await expect(store.get(OWNER)).rejects.toThrow(BackupRotationUnreadableError)
    await expect(store.put(record())).rejects.toThrow(BackupRotationUnreadableError)
    expect(await storage.getItem(BACKUP_ROTATION_STORAGE_KEY)).toBe(truncated)
  })

  it("fails closed over saved text that is empty or holds a value of the wrong shape", async () => {
    const key = OWNER.toLowerCase()
    const saved = record()
    for (const text of [
      "",
      "[]",
      blob(key, null),
      blob(key, { owner: 5 }),
      blob("0x99", saved),
      blob(key, { ...saved, phase: "typo" }),
      blob(key, { ...saved, phase: "attention" }),
      blob(key, { ...saved, phase: "signed", plan: undefined }),
      blob(key, { ...saved, phase: "signed", approval: undefined }),
      blob(key, { ...saved, approval: { operation: 7, signature: "0x02" } }),
      blob(key, { ...saved, plan: { ...saved.plan, fundingAmount: "oops" } }),
      blob(key, { ...saved, funding: { sentAt: "soon" } }),
      blob(key, { ...saved, backup: { ...saved.backup, prfSlot: "third" } }),
      blob(key, { ...saved, backup: { ...saved.backup, envelopeHex: undefined } }),
      blob(key, { ...saved, phase: "signed", backup: { ...saved.backup, envelopeHex: "zz" } }),
      blob(key, { ...saved, backup: { ...saved.backup, envelopeHex: "01".repeat(61) } }),
    ]) {
      const storage = new InMemoryStorageAdapter()
      await storage.setItem(BACKUP_ROTATION_STORAGE_KEY, text)
      const store = new BackupRotationStore(storage)
      await expect(store.list()).rejects.toThrow(BackupRotationUnreadableError)
      expect(await storage.getItem(BACKUP_ROTATION_STORAGE_KEY)).toBe(text)
    }
  })

  it("reads a finished record back without its envelope and approval", async () => {
    const key = OWNER.toLowerCase()
    const storage = new InMemoryStorageAdapter()
    const finished = record({ phase: "done", approval: undefined })
    delete finished.backup.envelopeHex
    await storage.setItem(BACKUP_ROTATION_STORAGE_KEY, blob(key, finished))
    expect(await new BackupRotationStore(storage).get(OWNER)).toEqual(finished)
  })

  it("keeps nothing from a load it rejected, so a repaired blob is read whole", async () => {
    const key = OWNER.toLowerCase()
    const storage = new InMemoryStorageAdapter()
    await storage.setItem(
      BACKUP_ROTATION_STORAGE_KEY,
      JSON.stringify({ [key]: record({ phase: "signed" }), "0x22": null }),
    )
    const store = new BackupRotationStore(storage)
    await expect(store.get(OWNER)).rejects.toThrow(BackupRotationUnreadableError)
    const repaired = record({ phase: "published", funding: { sentAt: 5 } })
    await storage.setItem(
      BACKUP_ROTATION_STORAGE_KEY,
      JSON.stringify({
        [key]: repaired,
        "0x22": record({ owner: "0x22", plan: undefined, approval: undefined }),
      }),
    )
    expect(await store.get(OWNER)).toEqual(repaired)
    expect((await store.list()).length).toBe(2)
    const text = (await storage.getItem(BACKUP_ROTATION_STORAGE_KEY))!
    expect(JSON.parse(text)[key].phase).toBe("published")
  })

  it("drops a record only while it still passes the check", async () => {
    const store = new BackupRotationStore(new InMemoryStorageAdapter())
    await store.put(record())
    expect(await store.removeIf(OWNER, (current) => current.phase === "signed")).toBe(false)
    expect((await store.get(OWNER))?.attemptId).toBe("attempt-1")
    expect(await store.removeIf(OWNER, (current) => current.phase === "created")).toBe(true)
    expect(await store.get(OWNER)).toBeNull()
    expect(await store.removeIf(OWNER, () => true)).toBe(false)
  })

  it("keeps a record whose removal storage refused, so a retry still removes it", async () => {
    const storage = new FlakyStorage()
    const store = new BackupRotationStore(storage)
    await store.put(record())
    storage.refuseWrites = true
    await expect(store.remove(OWNER)).rejects.toThrow("disk full")
    expect((await store.get(OWNER))?.attemptId).toBe("attempt-1")
    storage.refuseWrites = false
    await store.remove(OWNER)
    expect(await store.get(OWNER)).toBeNull()
    expect(await storage.getItem(BACKUP_ROTATION_STORAGE_KEY)).not.toContain("attempt-1")
  })

  it("changes a record over what it holds, in one step", async () => {
    const store = new BackupRotationStore(new InMemoryStorageAdapter())
    await store.put(record())
    const next = await store.update(OWNER.toLowerCase(), (current) =>
      current ? { ...current, phase: "signed" } : null,
    )
    expect(next?.phase).toBe("signed")
    expect((await store.get(OWNER))?.phase).toBe("signed")
    expect(await store.update(`0x${"99".repeat(20)}`, (current) => current)).toBeNull()
  })

  it("tells listeners when the list changes", async () => {
    const store = new BackupRotationStore(new InMemoryStorageAdapter())
    await store.list()
    const seen: number[] = []
    store.onChanged((records) => seen.push(records.length))
    await store.put(record())
    await store.remove(OWNER)
    expect(seen).toEqual([1, 0])
  })
})
