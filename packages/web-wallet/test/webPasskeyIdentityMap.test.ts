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

  it("a clear racing an upsert leaves the map empty or whole, never half", async () => {
    const map = new WebPasskeyIdentityMap(new WebStorageAdapter(), RP)
    await map.upsert(entry("a"))
    await Promise.all([map.upsert(entry("b")), map.clear()])
    const raw = localStorage.getItem("obsidion.obsidion_web_passkey_identity_map")
    const entries = raw ? Object.keys(JSON.parse(raw).entries) : []
    expect([[], ["a", "b"]]).toContainEqual(entries.sort())
  })
})
