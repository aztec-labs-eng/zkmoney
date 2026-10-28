import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { createPool } from "../src/db/pool.js"
import { PgPotKeyStore } from "../src/potKeys/PgPotKeyStore.js"
import type { PotKeyRecord } from "../src/potKeys/router.js"

const pool = createPool()
const store = new PgPotKeyStore(pool)

const record = (over: Partial<PotKeyRecord> = {}): PotKeyRecord => ({
  bootstrap: `0x${"a1".repeat(20)}`,
  chainId: 31337,
  pubkey: `0x${"12".repeat(64)}`,
  signature: `0x${"ee".repeat(65)}`,
  keySignature: `0x${"34".repeat(64)}`,
  ...over,
})

beforeEach(() => pool.query("TRUNCATE pot_keys"))
afterAll(() => pool.end())

describe("PgPotKeyStore", () => {
  it("round-trips a record by bootstrap", async () => {
    await store.put(record())
    expect(await store.get(record().bootstrap)).toEqual(record())
    expect(await store.get(`0x${"b2".repeat(20)}`)).toBeNull()
  })

  it("keeps one row per bootstrap, the latest", async () => {
    await store.put(record())
    await store.put(record({ chainId: 11155111, signature: `0x${"dd".repeat(65)}` }))
    expect(await store.get(record().bootstrap)).toEqual(
      record({ chainId: 11155111, signature: `0x${"dd".repeat(65)}` }),
    )
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM pot_keys")
    expect(rows[0].n).toBe(1)
  })
})
