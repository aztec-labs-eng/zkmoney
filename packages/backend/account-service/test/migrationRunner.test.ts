/**
 * Ledger semantics of applyMigrations against the suite's throwaway Postgres (globalSetup):
 * files apply once, a failed file rolls back both its DDL and its ledger row, and a fixed file
 * applies on the next run. Runs in its own scratch database so the store tests' schema is untouched.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import pg from "pg"

import { applyMigrations } from "../src/db/applyMigrations.js"

// The globalSetup container; only the database differs.
const MAINTENANCE_URL = "postgres://postgres:postgres@localhost:5434/postgres"
const SCRATCH_DB = "migration_runner_test"

let pool: pg.Pool
let fixtures: string

async function tableExists(name: string): Promise<boolean> {
  const res = await pool.query("SELECT 1 FROM information_schema.tables WHERE table_name = $1", [
    name,
  ])
  return res.rowCount === 1
}

async function ledgerNames(): Promise<string[]> {
  const res = await pool.query("SELECT name FROM schema_migrations ORDER BY name")
  return res.rows.map((r: { name: string }) => r.name)
}

beforeAll(async () => {
  const admin = new pg.Pool({ connectionString: MAINTENANCE_URL })
  await admin.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`)
  await admin.query(`CREATE DATABASE ${SCRATCH_DB}`)
  await admin.end()

  pool = new pg.Pool({ connectionString: MAINTENANCE_URL.replace(/\/postgres$/, `/${SCRATCH_DB}`) })
  fixtures = mkdtempSync(join(tmpdir(), "migration-runner-"))
  writeFileSync(join(fixtures, "001_a.sql"), "CREATE TABLE runner_a (id int PRIMARY KEY)")
})

afterAll(async () => {
  await pool?.end()
  rmSync(fixtures, { recursive: true, force: true })
})

describe("applyMigrations", () => {
  it("applies pending files and records them", async () => {
    expect(await applyMigrations(pool, fixtures)).toEqual(["001_a.sql"])
    expect(await tableExists("runner_a")).toBe(true)
    expect(await ledgerNames()).toEqual(["001_a.sql"])
  })

  it("skips applied files on a second run", async () => {
    expect(await applyMigrations(pool, fixtures)).toEqual([])
  })

  it("rolls back a failed file: no partial DDL, no ledger row", async () => {
    writeFileSync(
      join(fixtures, "002_bad.sql"),
      "CREATE TABLE runner_b (id int PRIMARY KEY); INSERT INTO runner_b VALUES ('not an int')",
    )
    await expect(applyMigrations(pool, fixtures)).rejects.toThrow()
    expect(await tableExists("runner_b")).toBe(false)
    expect(await ledgerNames()).toEqual(["001_a.sql"])
  })

  it("applies the fixed file on the next run", async () => {
    writeFileSync(join(fixtures, "002_bad.sql"), "CREATE TABLE runner_b (id int PRIMARY KEY)")
    expect(await applyMigrations(pool, fixtures)).toEqual(["002_bad.sql"])
    expect(await tableExists("runner_b")).toBe(true)
    expect(await ledgerNames()).toEqual(["001_a.sql", "002_bad.sql"])
  })

  // Migration 009 is the real instance: CONCURRENTLY aborts with 25001 inside a transaction block.
  it("runs a no-transaction file outside a transaction block", async () => {
    writeFileSync(
      join(fixtures, "003_concurrent.sql"),
      "-- no-transaction\nCREATE INDEX CONCURRENTLY IF NOT EXISTS runner_a_id_idx ON runner_a (id)",
    )
    expect(await applyMigrations(pool, fixtures)).toEqual(["003_concurrent.sql"])
    const idx = await pool.query("SELECT 1 FROM pg_indexes WHERE indexname = 'runner_a_id_idx'")
    expect(idx.rowCount).toBe(1)
    expect(await ledgerNames()).toEqual(["001_a.sql", "002_bad.sql", "003_concurrent.sql"])
  })
})
