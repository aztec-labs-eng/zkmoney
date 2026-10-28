import { readFileSync } from "node:fs"
import pg from "pg"
import { expect, it } from "vitest"
import { migrationsSql, psql, testDatabaseUrl } from "../support/provisioner.js"

const migrations = new URL("../../src/db/migrations/", import.meta.url)
const indexSql = readFileSync(new URL("011a_cloud_console_index.sql", migrations), "utf8")
const checkSql = readFileSync(new URL("011b_cloud_console_index_check.sql", migrations), "utf8")

it("keeps writers available and detects an interrupted concurrent build before replay", async () => {
  psql("postgres", "postgres", "CREATE DATABASE index_build")
  psql("postgres", "index_build", migrationsSql("011_cloud_console_read_model.sql"))
  const url = testDatabaseUrl("index_build")
  const writer = new pg.Client({ connectionString: url })
  const builder = new pg.Client({ connectionString: url })
  const observer = new pg.Client({ connectionString: url, statement_timeout: 1000 })
  await Promise.all([writer.connect(), builder.connect(), observer.connect()])
  let building: Promise<unknown> | undefined
  try {
    await writer.query("BEGIN")
    await writer.query(
      "INSERT INTO error_reports (title, message) VALUES ('uncommitted fixture', 'x')",
    )
    const pid = (await builder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid
    building = builder.query(indexSql).catch((error: unknown) => error)
    let waiting = false
    for (let i = 0; i < 100; i++) {
      const state = await observer.query(
        "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
        [pid],
      )
      if (state.rows[0]?.wait_event_type === "Lock") {
        waiting = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(waiting).toBe(true)
    await expect(
      observer.query("INSERT INTO error_reports (title, message) VALUES ('live fixture', 'x')"),
    ).resolves.toMatchObject({ rowCount: 1 })
    await observer.query("SELECT pg_cancel_backend($1)", [pid])
    expect(await building).toMatchObject({ code: "57014" })
    await writer.query("ROLLBACK")
    await expect(observer.query(checkSql)).rejects.toThrow(/index is invalid/)
    await observer.query("DROP INDEX CONCURRENTLY public.error_reports_environment_created_id_idx")
    await observer.query(indexSql)
    await observer.query(checkSql)
    const oid = (
      await observer.query(
        "SELECT 'error_reports_environment_created_id_idx'::regclass::oid AS oid",
      )
    ).rows[0].oid
    await observer.query(indexSql)
    await observer.query(checkSql)
    expect(
      (
        await observer.query(
          "SELECT 'error_reports_environment_created_id_idx'::regclass::oid AS oid",
        )
      ).rows[0].oid,
    ).toBe(oid)
    expect((await observer.query("SELECT title FROM error_reports")).rows).toEqual([
      { title: "live fixture" },
    ])
  } finally {
    await writer.query("ROLLBACK").catch(() => undefined)
    await building
    await Promise.all([writer.end(), builder.end(), observer.end()])
  }
}, 15000)

it.each([
  ["another column", "column", "(title)"],
  ["ascending keys", "ascending", "(report_environment, created_at, id)"],
  [
    "a predicate",
    "partial",
    "(report_environment, created_at DESC, id DESC) WHERE report_environment IS NOT NULL",
  ],
  [
    "an included column",
    "include",
    "(report_environment, created_at DESC, id DESC) INCLUDE (title)",
  ],
])(
  "refuses a same-named index built with %s until it is rebuilt",
  async (_label, slug, definition) => {
    const database = `index_${slug}`
    psql("postgres", "postgres", `CREATE DATABASE ${database}`)
    psql("postgres", database, migrationsSql("011_cloud_console_read_model.sql"))
    const client = new pg.Client({ connectionString: testDatabaseUrl(database) })
    await client.connect()
    try {
      await client.query(
        `CREATE INDEX error_reports_environment_created_id_idx ON error_reports ${definition}`,
      )
      await client.query(indexSql)
      await expect(client.query(checkSql)).rejects.toThrow(/differs from its definition/)
      await client.query("DROP INDEX CONCURRENTLY public.error_reports_environment_created_id_idx")
      await client.query(indexSql)
      await client.query(checkSql)
    } finally {
      await client.end()
    }
  },
)
