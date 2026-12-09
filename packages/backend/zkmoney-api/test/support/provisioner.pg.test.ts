import pg from "pg"
import { expect, it, vi } from "vitest"
import { copyText, dropDatabase, sql, testDatabaseUrl } from "./provisioner.js"

it("drops a database once its open session has closed, and does not end the session", async () => {
  const database = `zkmoney_api_drop_${process.pid}`
  await sql("postgres", `CREATE DATABASE ${database}`)
  const session = new pg.Client({ connectionString: testDatabaseUrl(database) })
  await session.connect()
  const dropped = dropDatabase(database)
  const drops = `SELECT FROM pg_stat_activity WHERE state = 'active' AND query LIKE 'DROP DATABASE%'`
  // A forced drop ends the session, and its query fails. Postgres waits 5 seconds for the session to close.
  await vi.waitFor(async () => expect((await session.query(drops)).rowCount).toBe(1), {
    timeout: 4_000,
  })
  await session.end()
  await dropped

  const left = `SELECT datname FROM pg_database WHERE datname = '${database}'`
  expect(await copyText("postgres", left)).toBe("")
})
