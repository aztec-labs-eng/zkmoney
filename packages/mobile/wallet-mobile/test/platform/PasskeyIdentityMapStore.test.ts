import { describe, it, expect } from "vitest"
import {
  PasskeyIdentityMapStore,
  type IPasskeyIdentityMapBackend,
} from "../../src/platform/passkey/PasskeyIdentityMapStore"

class FakeBackend implements IPasskeyIdentityMapBackend {
  value: string | null = null
  async storePasskeyIdentityMap(json: string): Promise<void> {
    this.value = json
  }
  async loadPasskeyIdentityMap(): Promise<string | null> {
    return this.value
  }
}

describe("PasskeyIdentityMapStore", () => {
  it("creates a versioned document on first upsert", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("cred-1", { usertag: "alice", l2Address: "0xABC" })

    const doc = JSON.parse(backend.value!)
    expect(doc.version).toBe(1)
    expect(doc.entries["cred-1"].usertag).toBe("alice")
    expect(doc.entries["cred-1"].l2Address).toBe("0xabc") // lowercased
    expect(doc.entries["cred-1"].updatedAt).toBeGreaterThan(0)
  })

  it("merges partial patches without dropping existing fields", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("cred-1", { l2Address: "0xABC" })
    await store.upsert("cred-1", { usertag: "alice" })

    const entry = await store.lookup("cred-1")
    expect(entry).toMatchObject({ usertag: "alice", l2Address: "0xabc" })
  })

  it("normalizes the pubkey (strips 0x, lowercases) and merges it like other fields", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("cred-1", { l2Address: "0xABC", pubkey: "0x" + "AB".repeat(64) })
    expect((await store.lookup("cred-1"))?.pubkey).toBe("ab".repeat(64))

    // A pubkey-less patch keeps the stored pubkey.
    await store.upsert("cred-1", { usertag: "alice" })
    const entry = await store.lookup("cred-1")
    expect(entry).toMatchObject({ usertag: "alice", pubkey: "ab".repeat(64) })

    // Entries without a pubkey simply omit the field.
    await store.upsert("cred-2", { usertag: "bob" })
    expect((await store.lookup("cred-2"))?.pubkey).toBeUndefined()
  })

  it("keeps independent entries for different credentials", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("cred-1", { usertag: "alice", l2Address: "0x01" })
    await store.upsert("cred-2", { usertag: "bob", l2Address: "0x02" })

    expect((await store.lookup("cred-1"))?.usertag).toBe("alice")
    expect((await store.lookup("cred-2"))?.usertag).toBe("bob")
  })

  it("returns null on lookup miss and empty entries when backend is empty", async () => {
    const store = new PasskeyIdentityMapStore(new FakeBackend())
    expect(await store.lookup("nope")).toBeNull()
    expect(await store.entries()).toEqual({})
  })

  it("treats corrupt JSON as empty and recovers on the next write", async () => {
    const backend = new FakeBackend()
    backend.value = "{not json"
    const store = new PasskeyIdentityMapStore(backend)

    expect(await store.lookup("cred-1")).toBeNull()
    await store.upsert("cred-1", { usertag: "alice" })
    expect((await store.lookup("cred-1"))?.usertag).toBe("alice")
  })

  it("findByL2Address is case-insensitive and prefers the newest entry", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("cred-old", { usertag: "old", l2Address: "0xAA" })
    await new Promise((r) => setTimeout(r, 5))
    await store.upsert("cred-new", { usertag: "new", l2Address: "0xaa" })

    const hit = await store.findByL2Address("0xAA")
    expect(hit?.credentialId).toBe("cred-new")
    expect(hit?.usertag).toBe("new")
  })

  it("serializes concurrent upserts (no lost update)", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await Promise.all([
      store.upsert("cred-1", { usertag: "alice" }),
      store.upsert("cred-2", { usertag: "bob" }),
    ])

    expect((await store.lookup("cred-1"))?.usertag).toBe("alice")
    expect((await store.lookup("cred-2"))?.usertag).toBe("bob")
  })
})
