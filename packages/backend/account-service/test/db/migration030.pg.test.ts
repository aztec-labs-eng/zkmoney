import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { createPool } from "../../src/db/pool.js"
import { PgClaimStore, type ReserveParams } from "../../src/stores/PgClaimStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"

// migrate.ts re-applies every file on every deploy, so 030 runs against live claims each time.
const pool = createPool()
const store = new PgClaimStore(pool, new IdentityHasher("test-pepper"))

const sql = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../src/db/migrations/030_domain_claims_nonce.sql",
  ),
  "utf-8",
)

const T0 = 9_000_000
const params = (over: Partial<ReserveParams>): ReserveParams => ({
  keyId: "device-key-1",
  nameHash: ("0x" + "11".repeat(32)) as Hex,
  userAddress: ("0x" + "aa".repeat(20)) as Address,
  nonce: 1n,
  nowSeconds: T0,
  validityWindowSeconds: 3600,
  leaseSeconds: 5,
  maxAttempts: 5,
  ...over,
})

beforeEach(async () => {
  await pool.query("TRUNCATE domain_claims")
})

afterAll(async () => {
  await pool.end()
})

describe("migration 030", () => {
  it("re-runs over live claims without freeing a nonce they hold or replaced", async () => {
    await store.reserve(params({ nonce: 1n }))
    // Past the lease, so the row moves on to nonce 2 and keeps nonce 1 as replaced.
    await store.reserve(params({ nonce: 2n, nowSeconds: T0 + 10 }))

    await pool.query(sql)
    await pool.query(sql)

    const later = { nowSeconds: T0 + 20 }
    expect((await store.reserve(params({ nonce: 1n, ...later }))).kind).toBe("nonce_taken")
    expect((await store.reserve(params({ keyId: "device-key-2", nonce: 2n, ...later }))).kind).toBe(
      "nonce_taken",
    )
  })
})
