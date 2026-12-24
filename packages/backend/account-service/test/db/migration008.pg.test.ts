import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { createPool } from "../../src/db/pool.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"

// migrate.ts re-applies every file on every deploy, so 008's DELETE runs against live claims each time.
const pool = createPool()
const hasher = new IdentityHasher("test-pepper")

const NAME = Buffer.from("11".repeat(32), "hex")
const ADDR = Buffer.from("aa".repeat(20), "hex")

const sql = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../src/db/migrations/008_purge_plaintext_identity.sql",
  ),
  "utf-8",
)

// sponsorship_quota is dropped by 011 after globalSetup's run. A missing table fails the whole
// batch, so run each statement alone and tolerate "does not exist", as migrate.ts does per file.
async function runMigration008() {
  const statements = sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
  for (const statement of statements) {
    await pool.query(statement).catch((err: unknown) => {
      if (err instanceof Error && err.message.includes("does not exist")) return
      throw err
    })
  }
}

beforeEach(async () => {
  await pool.query("TRUNCATE domain_claims")
})

afterAll(async () => {
  await pool.end()
})

describe("migration 008", () => {
  it("deletes 20-byte plaintext rows and never touches 32-byte digests, so re-runs are no-ops", async () => {
    const now = Math.floor(Date.now() / 1000)
    // Each row its own nonce: domain_claims_nonce_idx allows no two rows one.
    const insert = (key: string, address: Buffer, nonce: string) =>
      pool.query(
        `INSERT INTO domain_claims
           (key_id, name_hash, user_address, nonce, deadline, status, attempts, lease_expires_at)
         VALUES ($1, $2, $3, $4, $5, 'reserved', 1, $6)`,
        [key, NAME, address, nonce, String(now + 3600), new Date(Date.now() + 120_000)],
      )
    await insert("plaintext", ADDR, "1")
    await insert("hashed", hasher.hash("domain-claims:user-address", ADDR), "2")

    await runMigration008()
    const first = await pool.query("SELECT key_id FROM domain_claims")
    expect(first.rows.map((r) => r.key_id)).toEqual(["hashed"])

    await runMigration008()
    const second = await pool.query("SELECT key_id FROM domain_claims")
    expect(second.rows.map((r) => r.key_id)).toEqual(["hashed"])
  })
})
