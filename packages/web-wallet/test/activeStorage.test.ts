/** The cached master key's shape on disk, the session binding's three states, and the id encoding. */
import { Fr } from "@aztec/aztec.js/fields"
import { beforeEach, describe, expect, it } from "vitest"
import {
  __resetSessionBindingForTests,
  awaitHandoffMaterial,
  bindSession,
  bindSessionFromPointers,
  boundSession,
  clearActiveStorage,
  clearCachedMsk,
  HANDOFF_MAX_AGE_MS,
  isSessionBindingInitialized,
  readCachedMsk,
  readHandoffMaterial,
  setActiveCredentialId,
  setActiveStorageId,
  storageIdFromSecret,
  takeHandoffMaterial,
  writeCachedMsk,
  writeHandoffMaterial,
  type HandoffMaterial,
} from "../src/platform/storage/activeStorage"

const MSK = `0x${"1f".repeat(32)}`

describe("cached master key", () => {
  beforeEach(() => localStorage.clear())

  it("round-trips the session it was committed under", () => {
    writeCachedMsk({ v: 1, storageId: "s", credentialId: "c", msk: MSK })
    expect(readCachedMsk()).toEqual({ v: 1, storageId: "s", credentialId: "c", msk: MSK })
    expect(JSON.parse(localStorage.getItem("webwallet.msk")!)).toEqual({
      v: 1,
      storageId: "s",
      credentialId: "c",
      msk: MSK,
    })
  })

  it.each([
    ["not json", "{"],
    ["another version", JSON.stringify({ v: 2, storageId: "s", credentialId: "c", msk: MSK })],
    ["no credential", JSON.stringify({ v: 1, storageId: "s", msk: MSK })],
    ["a short key", JSON.stringify({ v: 1, storageId: "s", credentialId: "c", msk: "0x1f" })],
    [
      "a key without the prefix",
      JSON.stringify({ v: 1, storageId: "s", credentialId: "c", msk: "1f".repeat(32) }),
    ],
  ])("removes a blob this wallet did not write (%s)", (_name, raw) => {
    localStorage.setItem("webwallet.msk", raw)
    expect(readCachedMsk()).toBeNull()
    expect(localStorage.getItem("webwallet.msk")).toBeNull()
  })

  it("goes with the pointers", () => {
    setActiveStorageId("s")
    setActiveCredentialId("c")
    writeCachedMsk({ v: 1, storageId: "s", credentialId: "c", msk: MSK })
    clearActiveStorage()
    expect(readCachedMsk()).toBeNull()
    expect(localStorage.getItem("webwallet.storageId")).toBeNull()
    clearCachedMsk()
  })
})

describe("session binding", () => {
  beforeEach(() => localStorage.clear())

  it("starts uninitialised and refuses a read until the boot path binds it", () => {
    __resetSessionBindingForTests("uninitialized")
    expect(isSessionBindingInitialized()).toBe(false)
    expect(() => boundSession()).toThrow(/session binding/)
  })

  it("binds from the pointers as they stand", () => {
    __resetSessionBindingForTests("uninitialized")
    setActiveStorageId("s")
    setActiveCredentialId("c")
    expect(bindSessionFromPointers()).toEqual({ storageId: "s", credentialId: "c" })
    expect(boundSession()).toEqual({ storageId: "s", credentialId: "c" })
    clearActiveStorage()
    expect(bindSessionFromPointers()).toBeNull()
    expect(boundSession()).toBeNull()
  })

  it("holds what it was bound to, whatever the pointers do afterwards", () => {
    bindSession({ storageId: "s", credentialId: "c" })
    setActiveStorageId("other")
    expect(boundSession()).toEqual({ storageId: "s", credentialId: "c" })
    bindSession(null)
    expect(boundSession()).toBeNull()
  })
})

describe("storageIdFromSecret", () => {
  it("hashes the key's 32 big-endian bytes, the encoding a cached hex key must reproduce", async () => {
    const key = Fr.fromString("0x01")
    const bytes = new Uint8Array(key.toBuffer())
    expect(bytes).toHaveLength(32)
    expect(bytes[31]).toBe(1)
    expect(bytes.slice(0, 31).every((b) => b === 0)).toBe(true)
    const fromHex = new Uint8Array(Buffer.from(key.toString().slice(2), "hex"))
    expect(await storageIdFromSecret(fromHex)).toBe(await storageIdFromSecret(bytes))
    expect(await storageIdFromSecret(bytes)).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe("hand-off material", () => {
  const RP = "localhost"
  const now = 1_700_000_000_000
  const material = (over: Partial<HandoffMaterial> = {}): HandoffMaterial => ({
    v: 1,
    derivedAt: now - 5_000,
    rpId: RP,
    credentialId: "cred",
    pubkeyHex: `0x${"ab".repeat(64)}`,
    candidates: { first: `0x${"11".repeat(32)}` },
    ...over,
  })

  beforeEach(() => localStorage.clear())

  it("is taken once, by the hand-off naming its credential", async () => {
    writeHandoffMaterial(material())
    expect(await takeHandoffMaterial("cred", RP, now)).toEqual(material())
    expect(readHandoffMaterial()).toBeNull()
    expect(await takeHandoffMaterial("cred", RP, now)).toBeNull()
  })

  it("stays for its own hand-off when another credential asks", async () => {
    writeHandoffMaterial(material())
    expect(await takeHandoffMaterial("other", RP, now)).toBeNull()
    expect(readHandoffMaterial()).toEqual(material())
  })

  it("is removed unread under another relying party", async () => {
    writeHandoffMaterial(material({ rpId: "elsewhere.example" }))
    expect(await takeHandoffMaterial("cred", RP, now)).toBeNull()
    expect(readHandoffMaterial()).toBeNull()
  })

  it.each([
    ["older than ten minutes", now - HANDOFF_MAX_AGE_MS - 1],
    ["two minutes in the future", now + 2 * 60_000],
    ["not a safe integer", Number.MAX_SAFE_INTEGER + 2],
  ])("a stamp %s is refused and the material removed", async (_name, derivedAt) => {
    writeHandoffMaterial(material({ derivedAt }))
    expect(await takeHandoffMaterial("cred", RP, now)).toBeNull()
    expect(readHandoffMaterial()).toBeNull()
  })

  it("a stamp thirty seconds ahead, or just inside ten minutes, is accepted", async () => {
    writeHandoffMaterial(material({ derivedAt: now + 30_000 }))
    expect(await takeHandoffMaterial("cred", RP, now)).not.toBeNull()
    writeHandoffMaterial(material({ derivedAt: now - HANDOFF_MAX_AGE_MS }))
    expect(await takeHandoffMaterial("cred", RP, now)).not.toBeNull()
  })

  it.each([
    ["no candidates", JSON.stringify({ ...material(), candidates: {} })],
    ["a short candidate", JSON.stringify({ ...material(), candidates: { first: "0x11" } })],
    ["a short key", JSON.stringify({ ...material(), pubkeyHex: "0xab" })],
    ["not json", "{"],
  ])("a blob the bridge would not write (%s) is removed on read", (_name, raw) => {
    localStorage.setItem("webwallet.handoff", raw)
    expect(readHandoffMaterial()).toBeNull()
    expect(localStorage.getItem("webwallet.handoff")).toBeNull()
  })

  it("a logout's pointer clear leaves it alone", () => {
    writeHandoffMaterial(material())
    clearActiveStorage()
    expect(readHandoffMaterial()).toEqual(material())
  })

  describe("awaiting the bridge's write", () => {
    it("returns at once when the material is already there", async () => {
      writeHandoffMaterial(material({ derivedAt: Date.now() }))
      expect(await awaitHandoffMaterial("cred", RP, 2_000)).not.toBeNull()
    })

    it("takes material another tab writes while it waits", async () => {
      const pending = awaitHandoffMaterial("cred", RP, 2_000)
      await new Promise((r) => setTimeout(r, 5))
      writeHandoffMaterial(material({ derivedAt: Date.now() }))
      window.dispatchEvent(new StorageEvent("storage", { key: "webwallet.handoff" }))
      expect(await pending).not.toBeNull()
      expect(readHandoffMaterial()).toBeNull()
    })

    it("a write landing between the listener and the first read is not missed", async () => {
      // The listener is armed before the first take runs, so a write that lands in the same tick
      // is either seen by the take or by the event; either way the wait ends with the material.
      const pending = awaitHandoffMaterial("cred", RP, 2_000)
      writeHandoffMaterial(material({ derivedAt: Date.now() }))
      window.dispatchEvent(new StorageEvent("storage", { key: "webwallet.handoff" }))
      expect(await pending).not.toBeNull()
    })

    it("gives up after the wait with nothing there", async () => {
      expect(await awaitHandoffMaterial("cred", RP, 10)).toBeNull()
    })

    it("does not wait at all with a zero budget", async () => {
      const started = Date.now()
      expect(await awaitHandoffMaterial("cred", RP, 0)).toBeNull()
      expect(Date.now() - started).toBeLessThan(50)
    })
  })
})
