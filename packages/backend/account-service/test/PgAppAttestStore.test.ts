import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { createPool } from "../src/db/pool.js"
import { PgAppAttestStore } from "../src/stores/PgAppAttestStore.js"

// createPool() reads DATABASE_URL set by globalSetup; max:10 gives the
// concurrent-advance test ≥2 real connections so the two CAS calls overlap at the DB.
const pool = createPool()
const store = new PgAppAttestStore(pool)

const KEY = "device-key-cas"
const PUBKEY = "04" + "ab".repeat(64)

beforeEach(async () => {
  await pool.query("TRUNCATE app_attest_keys")
})

afterAll(async () => {
  await pool.end()
})

describe("PgAppAttestStore", () => {
  it("register stores the pubkey and seeds counter 0", async () => {
    await store.register(KEY, PUBKEY)
    const rec = await store.getByKeyId(KEY)
    expect(rec?.publicKey).toBe(PUBKEY)
    expect(rec?.counter).toBe(0)
  })

  it("re-register rewrites the pubkey but never the counter", async () => {
    await store.register(KEY, PUBKEY)
    await store.advanceCounter(KEY, 7)
    await store.register(KEY, "04" + "cd".repeat(64))
    const rec = await store.getByKeyId(KEY)
    expect(rec?.publicKey).toBe("04" + "cd".repeat(64))
    expect(rec?.counter).toBe(7)
  })

  it("advanceCounter is a strict monotonic CAS (rejects equal and lower)", async () => {
    await store.register(KEY, PUBKEY)
    expect(await store.advanceCounter(KEY, 5)).toBe(true)
    expect(await store.advanceCounter(KEY, 5)).toBe(false) // equal → replay
    expect(await store.advanceCounter(KEY, 4)).toBe(false) // lower → rollback
    expect(await store.advanceCounter(KEY, 6)).toBe(true)
    expect((await store.getByKeyId(KEY))?.counter).toBe(6)
  })

  it("two concurrent advances to the same counter: exactly one wins (atomic CAS)", async () => {
    await store.register(KEY, PUBKEY)
    const [a, b] = await Promise.all([store.advanceCounter(KEY, 9), store.advanceCounter(KEY, 9)])
    expect([a, b].filter(Boolean).length).toBe(1)
    expect((await store.getByKeyId(KEY))?.counter).toBe(9)
  })

  it("advanceCounter on an unknown keyId returns false", async () => {
    expect(await store.advanceCounter("no-such-key", 1)).toBe(false)
  })
})
