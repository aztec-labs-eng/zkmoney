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
    expect(doc.version).toBe(2)
    expect(doc.entries["cred-1"].usertag).toBe("alice")
    expect(doc.entries["cred-1"].l2Address).toBe("0xabc") // lowercased
    expect(doc.entries["cred-1"].rpId).toBe("auth.zk.money")
    expect(doc.entries["cred-1"].updatedAt).toBeGreaterThan(0)
  })

  it("drops a pre-cutover (version 1) document so obsidion.xyz creds never resolve", async () => {
    const backend = new FakeBackend()
    // A v1 document as written by the obsidion.xyz-era app (no rpId tag).
    backend.value = JSON.stringify({
      version: 1,
      entries: { "old-cred": { usertag: "alice", l2Address: "0xabc", updatedAt: 1 } },
    })
    const store = new PasskeyIdentityMapStore(backend)

    expect(await store.lookup("old-cred")).toBeNull()
    expect(await store.entries()).toEqual({})

    // The next write re-versions the document and drops the stale entry.
    await store.upsert("new-cred", { usertag: "bob", l2Address: "0xdef" })
    const doc = JSON.parse(backend.value!)
    expect(doc.version).toBe(2)
    expect(Object.keys(doc.entries)).toEqual(["new-cred"])
  })

  it("drops entries tagged with a different RP", async () => {
    const backend = new FakeBackend()
    backend.value = JSON.stringify({
      version: 2,
      entries: {
        "auth-cred": { usertag: "alice", l2Address: "0xaa", rpId: "auth.zk.money", updatedAt: 2 },
        "old-cred": { usertag: "bob", l2Address: "0xbb", rpId: "obsidion.xyz", updatedAt: 2 },
      },
    })
    const store = new PasskeyIdentityMapStore(backend)

    expect((await store.lookup("auth-cred"))?.usertag).toBe("alice")
    expect(await store.lookup("old-cred")).toBeNull()
  })

  it("merges partial patches without dropping existing fields", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("cred-1", { l2Address: "0xABC" })
    await store.upsert("cred-1", { usertag: "alice" })

    const entry = await store.lookup("cred-1")
    expect(entry).toMatchObject({ usertag: "alice", l2Address: "0xabc" })
  })

  it("rebinds the tagged entry to a migrated account's new L2 address (constant tag)", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)
    // Same passkey, tag bound to the v4 address; the v5 account is a new address.
    await store.upsert("cred-1", { usertag: "alice", l2Address: "0xV4" })
    expect(await store.findByL2Address("0xV5")).toBeNull()

    expect(await store.rebindUsertagToAddress("0xV5")).toBe("alice")

    // The new address now resolves, tag unchanged.
    expect(await store.findByL2Address("0xV5")).toMatchObject({
      usertag: "alice",
      l2Address: "0xv5",
    })
  })

  it("rebind returns null when no tagged entry exists", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)
    await store.upsert("cred-1", { l2Address: "0xV4", isMskRoot: true }) // slot entry, no usertag
    expect(await store.rebindUsertagToAddress("0xV5")).toBeNull()
  })

  it("rebind keyed by credentialId picks the caller's own entry, not the newest tagged one", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)
    await store.upsert("cred-alice", { usertag: "alice", l2Address: "0xA4" })
    await store.upsert("cred-bob", { usertag: "bob", l2Address: "0xB4" }) // newest

    expect(await store.rebindUsertagToAddress("0xA5", "cred-alice")).toBe("alice")

    // Alice's entry moved; Bob's is untouched.
    expect((await store.lookup("cred-alice"))?.l2Address).toBe("0xa5")
    expect((await store.lookup("cred-bob"))?.l2Address).toBe("0xb4")
  })

  it("rebind falls back to the newest tagged entry when the credentialId entry has no usertag", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)
    // Tag claimed under a rotated credential; the active credential's entry is tag-less.
    await store.upsert("cred-root", { usertag: "alice", l2Address: "0xV4" })
    await store.upsert("cred-rotated", { l2Address: "0xV4", isMskRoot: false })

    expect(await store.rebindUsertagToAddress("0xV5", "cred-rotated")).toBe("alice")
    expect((await store.lookup("cred-root"))?.l2Address).toBe("0xv5")
  })

  it("preserves prfSlot/prfAaguid/isMskRoot when a later breadcrumb upsert omits them (R11)", async () => {
    // This is the load-bearing case: the slot is written at account creation,
    // and a later tag-claim breadcrumb (usertag/l2Address/pubkey, NO slot) must
    // NOT erase it — otherwise a GPM credential silently reverts to default-first.
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("cred-1", {
      prfSlot: "second",
      prfAaguid: "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4",
      l2Address: "0xACC",
      isMskRoot: true,
    })
    // Breadcrumb write with no slot fields (mirrors recordPasskeyIdentityMapping).
    await store.upsert("cred-1", { usertag: "alice", pubkey: "0x" + "ab".repeat(64) })

    const entry = await store.lookup("cred-1")
    expect(entry?.prfSlot).toBe("second")
    expect(entry?.prfAaguid).toBe("ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4")
    expect(entry?.isMskRoot).toBe(true)
    expect(entry?.usertag).toBe("alice")
  })

  it("round-trips authenticatorType and preserves it across a later partial upsert (R4/R11)", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("cred-yk", {
      authenticatorType: "security-key",
      prfSlot: "first",
      l2Address: "0xACC",
      isMskRoot: true,
    })
    expect((await store.lookup("cred-yk"))?.authenticatorType).toBe("security-key")

    // A later breadcrumb upsert with no authenticatorType must NOT erase it —
    // else recovery would dispatch to the platform sheet, never the key.
    await store.upsert("cred-yk", { usertag: "alice" })
    expect((await store.lookup("cred-yk"))?.authenticatorType).toBe("security-key")
  })

  it("records a rotated credential as isMskRoot:false and preserves the flag", async () => {
    const backend = new FakeBackend()
    const store = new PasskeyIdentityMapStore(backend)

    await store.upsert("rotated", { isMskRoot: false, l2Address: "0xACC" })
    expect((await store.lookup("rotated"))?.isMskRoot).toBe(false)

    await store.upsert("rotated", { usertag: "alice" })
    expect((await store.lookup("rotated"))?.isMskRoot).toBe(false)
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
