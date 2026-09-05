/** The cached master key's shape on disk, the session binding's three states, and the id encoding. */
import { Fr } from "@aztec/aztec.js/fields"
import { beforeEach, describe, expect, it } from "vitest"
import {
  __resetSessionBindingForTests,
  bindSession,
  bindSessionFromPointers,
  boundSession,
  clearActiveStorage,
  clearCachedMsk,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
  storageIdFromSecret,
  writeCachedMsk,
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
  ])(
    "reads a blob this wallet did not write (%s) as no cache, and leaves it for the next commit",
    (_name, raw) => {
      localStorage.setItem("webwallet.msk", raw)
      expect(readCachedMsk()).toBeNull()
      expect(localStorage.getItem("webwallet.msk")).toBe(raw)
      writeCachedMsk({ v: 1, storageId: "s", credentialId: "c", msk: MSK })
      expect(readCachedMsk()).not.toBeNull()
    },
  )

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
    // sha256("zk.money/storage-id" || 0x00…01): the id every reader of the namespace must agree on.
    expect(await storageIdFromSecret(bytes)).toBe(
      "cbb1066358144ae11bb2bbee06277dbafb1277b353841901b4f5af56a1afc512",
    )
  })
})
