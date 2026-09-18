/** Two writers of the breadcrumb map never erase each other: every mutation runs under one lock. */
import { beforeEach, describe, expect, it } from "vitest"
import {
  WebPasskeyIdentityMap,
  hasRecordFor,
  rememberUsertag,
  usertagFor,
} from "../src/platform/auth/WebPasskeyIdentityMap"
import { WebStorageAdapter } from "../src/platform/storage/WebStorageAdapter"

const RP = "localhost"
const entry = (credentialId: string) => ({
  credentialId,
  l2Address: `0x${credentialId.repeat(32).slice(0, 64)}`,
  pubkey: "ab".repeat(64),
  isMskRoot: true,
})
/** The raw stored entry, timestamp included. */
const stored = (credentialId: string) =>
  JSON.parse(localStorage.getItem("obsidion.obsidion_web_passkey_identity_map")!).entries[
    credentialId
  ]

describe("WebPasskeyIdentityMap creation list", () => {
  beforeEach(() => localStorage.clear())

  it("lands on a fresh entry, and a fresh entry without one stores no key", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert({ ...entry("a"), transports: ["usb"] })
    expect((await map.get("a"))?.transports).toEqual(["usb"])
    await map.upsert(entry("b"))
    expect(stored("b")).not.toHaveProperty("transports")
    await map.upsert({ ...entry("c"), transports: undefined })
    expect(stored("c")).not.toHaveProperty("transports")
  })

  it("a stored list survives a re-record with another list or with none", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert({ ...entry("a"), transports: ["hybrid", "internal"] })
    await map.upsert({ ...entry("a"), transports: ["usb"] })
    expect((await map.get("a"))?.transports).toEqual(["hybrid", "internal"])
    await map.upsert({ ...entry("a"), transports: undefined })
    expect((await map.get("a"))?.transports).toEqual(["hybrid", "internal"])
    await map.upsert({ ...entry("a"), l2Address: "0xmoved" })
    expect(await map.get("a")).toMatchObject({
      l2Address: "0xmoved",
      transports: ["hybrid", "internal"],
    })
  })

  it("two writers racing with different lists: the first to take the lock is kept", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    expect(await map.get("a")).toBeUndefined()
    await Promise.all([
      map.upsert({ ...entry("a"), transports: ["hybrid", "internal"] }),
      map.upsert({ ...entry("a"), l2Address: "0xlater", transports: ["usb"] }),
    ])
    expect(await map.get("a")).toMatchObject({
      l2Address: "0xlater",
      transports: ["hybrid", "internal"],
    })
  })
})

describe("WebPasskeyIdentityMap under concurrent writers", () => {
  beforeEach(() => localStorage.clear())

  it("two concurrent upserts for different credentials both land", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await Promise.all([map.upsert(entry("a")), map.upsert(entry("b"))])
    expect(hasRecordFor(RP, "a")).toBe(true)
    expect(hasRecordFor(RP, "b")).toBe(true)
  })

  it("a usertag hint racing an upsert keeps both effects", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert(entry("a"))
    await Promise.all([map.upsert(entry("b")), rememberUsertag(RP, "a", "alice")])
    expect(usertagFor(RP, "a")).toBe("alice")
    expect(hasRecordFor(RP, "b")).toBe(true)
  })

  it("an inferred list lands only on an entry with no creation list and no inference", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert({ ...entry("a"), prfSlot: "first" })
    await rememberUsertag(RP, "a", "alice")
    const before = stored("a")

    await map.setInferredTransports("a", ["usb", "nfc"])
    expect((await map.get("a"))?.inferredTransports).toEqual(["usb", "nfc"])
    expect(stored("a")).toEqual({ ...before, inferredTransports: ["usb", "nfc"] })

    await map.setInferredTransports("a", ["ble"])
    expect((await map.get("a"))?.inferredTransports).toEqual(["usb", "nfc"])

    await map.upsert({ ...entry("b"), transports: ["hybrid"] })
    await map.setInferredTransports("b", ["usb"])
    expect((await map.get("b"))?.inferredTransports).toBeUndefined()

    await map.setInferredTransports("missing", ["usb"])
    expect(await map.get("missing")).toBeUndefined()
  })

  it("an entry under another RP is neither healed nor cleared", async () => {
    const other = new WebPasskeyIdentityMap(new WebStorageAdapter(), "other.example")
    await other.upsert(entry("a"))
    await other.setInferredTransports("a", ["nfc"])
    const before = stored("a")
    expect(before.inferredTransports).toEqual(["nfc"])
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.setInferredTransports("a", undefined)
    expect(stored("a")).toEqual(before)
    await map.setInferredTransports("a", ["usb"])
    expect(stored("a")).toEqual(before)
  })

  it("clearing an inference removes that field and nothing else", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert(entry("a"))
    const before = stored("a")
    await map.setInferredTransports("a", ["usb"])
    await map.setInferredTransports("a", undefined)
    expect(stored("a")).toEqual(before)
  })

  it("a re-record keeps a stored inference and cannot write one of its own", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert(entry("a"))
    await map.setInferredTransports("a", ["usb"])
    await map.upsert({ ...entry("a"), inferredTransports: ["ble"] })
    expect((await map.get("a"))?.inferredTransports).toEqual(["usb"])
    await map.upsert({ ...entry("b"), inferredTransports: ["ble"] })
    expect((await map.get("b"))?.inferredTransports).toBeUndefined()
  })

  it("healing an older root never makes it the newest", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert(entry("old"))
    await new Promise((resolve) => setTimeout(resolve, 2))
    await map.upsert(entry("new"))
    await map.setInferredTransports("old", ["usb"])
    expect((await map.getMskRoot())?.credentialId).toBe("new")
  })

  it("a creation list that lands first vetoes a heal issued against an older snapshot", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert(entry("a"))
    await Promise.all([
      map.upsert({ ...entry("a"), transports: ["usb"] }),
      map.setInferredTransports("a", ["usb", "nfc"]),
    ])
    expect((await map.get("a"))?.inferredTransports).toBeUndefined()
  })

  it("a queued clear lands before a heal issued after it", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert(entry("a"))
    await map.setInferredTransports("a", ["usb"])
    const cleared = map.setInferredTransports("a", undefined)
    const healed = map.setInferredTransports("a", ["nfc"])
    await Promise.all([cleared, healed])
    expect((await map.get("a"))?.inferredTransports).toEqual(["nfc"])
  })

  it("a clear racing an upsert leaves the map empty or whole, never half", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert(entry("a"))
    await Promise.all([map.upsert(entry("b")), map.clear()])
    const raw = localStorage.getItem("obsidion.obsidion_web_passkey_identity_map")
    const entries = raw ? Object.keys(JSON.parse(raw).entries) : []
    expect([[], ["a", "b"]]).toContainEqual(entries.sort())
  })
})
