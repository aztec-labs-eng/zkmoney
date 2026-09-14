import { afterAll, beforeAll, describe, expect, it } from "vitest"
import pg from "pg"
import { writeFileSync } from "node:fs"
import { ErrorReportsSource } from "../../src/sources/errorReports.js"
import { migrationQueries } from "./provisioner.js"

const admin = new pg.Pool({
  connectionString: "postgres://postgres:postgres@localhost:5438/staging",
})
const prodAdmin = new pg.Pool({
  connectionString: "postgres://postgres:postgres@localhost:5438/production",
})
const reader = new pg.Pool({
  connectionString:
    "postgres://cloud-console-error-report-reader-staging:staging-reader@localhost:5438/staging",
  statement_timeout: 3000,
  max: 3,
})
const prodReader = new pg.Pool({
  connectionString:
    "postgres://cloud-console-error-report-reader-production:production-reader@localhost:5438/production",
  statement_timeout: 3000,
  max: 3,
})
const source = new ErrorReportsSource("staging", reader, Buffer.alloc(32, 1))
const prod = new ErrorReportsSource("production", prodReader, Buffer.alloc(32, 1))
let time: string
const daysFromTime = (days: number) =>
  new Date(Date.parse(time + "Z") + days * 86_400_000).toISOString()
beforeAll(async () => {
  time = (
    await admin.query(
      "SELECT to_char(date_trunc('second', now()) - interval '1 minute', 'YYYY-MM-DD\"T\"HH24:MI:SS') AS t",
    )
  ).rows[0].t
  // Same timestamp, IDs whose decimal widths differ; outside the default window so counts below hold.
  for (const id of [9, 10, 99, 100])
    await admin.query(
      "INSERT INTO error_reports (id, title, message, report_environment, created_at) OVERRIDING SYSTEM VALUE VALUES ($1, 'width', 'x', 'staging', $2)",
      [id, daysFromTime(-10)],
    )
  for (const [pool, environment] of [
    [admin, "staging"],
    [prodAdmin, "production"],
  ] as const) {
    for (let n = 0; n < 5; n++)
      await pool.query(
        `INSERT INTO error_reports (id, title, message, detail, report_environment, created_at, app_version, context) OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          (9007199254740993n + BigInt(n)).toString(),
          `${environment} 猫 %_`,
          "<script>alert(1)</script>",
          "x".repeat(10000),
          environment,
          time + (n === 0 ? ".123457Z" : ".123456Z"),
          "a".repeat(40),
          n % 2 ? null : "send",
        ],
      )
    await pool.query(
      `INSERT INTO error_reports (title,message,report_environment,created_at) VALUES ('expired','x',$1,now()-interval '91 days'),('unclassified','x',NULL,now()),('wrong','x',$2,now())`,
      [environment, environment === "staging" ? "production" : "staging"],
    )
  }
})
afterAll(async () => {
  await Promise.all([admin.end(), prodAdmin.end(), reader.end(), prodReader.end()])
})

describe("real read-only Postgres", () => {
  it("isolates database logins and password rotation on the same server", async () => {
    const wrongDatabase = new pg.Pool({
      connectionString:
        "postgres://cloud-console-error-report-reader-staging:staging-reader@localhost:5438/production",
    })
    try {
      await expect(
        wrongDatabase.query("SELECT * FROM cloud_console_error_reports"),
      ).rejects.toMatchObject({ code: "42501" })
    } finally {
      await wrongDatabase.end()
    }
    await prodAdmin.query(
      `ALTER ROLE "cloud-console-error-report-reader-production" PASSWORD 'rotated-production'`,
    )
    const freshStaging = new pg.Pool({
      connectionString:
        "postgres://cloud-console-error-report-reader-staging:staging-reader@localhost:5438/staging",
    })
    const rotatedProduction = new pg.Pool({
      connectionString:
        "postgres://cloud-console-error-report-reader-production:rotated-production@localhost:5438/production",
    })
    const oldProduction = new pg.Pool({
      connectionString:
        "postgres://cloud-console-error-report-reader-production:production-reader@localhost:5438/production",
    })
    try {
      expect(
        (await freshStaging.query("SELECT * FROM cloud_console_error_reports")).rowCount,
      ).toBeGreaterThan(0)
      expect(
        (await rotatedProduction.query("SELECT * FROM cloud_console_error_reports")).rowCount,
      ).toBeGreaterThan(0)
      await expect(oldProduction.query("SELECT 1")).rejects.toMatchObject({ code: "28P01" })
    } finally {
      await Promise.all([freshStaging.end(), rotatedProduction.end(), oldProduction.end()])
      await prodAdmin.query(
        `ALTER ROLE "cloud-console-error-report-reader-production" PASSWORD 'production-reader'`,
      )
    }
  })

  it("paginates exact tuples without rounding or duplicates", async () => {
    const first = await source.list({ limit: 2 })
    expect(first.items[0].timestamp).toBe(time + ".123457Z")
    const second = await source.list({ limit: 2, cursor: first.nextCursor })
    const third = await source.list({ limit: 2, cursor: second.nextCursor })
    expect(new Set([...first.items, ...second.items, ...third.items].map((r) => r.id)).size).toBe(5)
    expect(third.nextCursor).toBeUndefined()
    expect(second.asOf).toBe(first.asOf)
    await expect(prod.list({ cursor: first.nextCursor })).rejects.toThrow("invalid_cursor")
  })
  it("orders equal timestamps by numeric id across decimal widths", async () => {
    const range = { from: daysFromTime(-11), to: daysFromTime(-9) }
    expect((await source.list({ ...range })).items.map((r) => r.id)).toEqual([
      "100",
      "99",
      "10",
      "9",
    ])
    const walked: string[] = []
    let cursor: string | undefined
    do {
      const page = await source.list({ ...range, limit: 1, cursor })
      walked.push(...page.items.map((r) => r.id))
      cursor = page.nextCursor
    } while (cursor)
    expect(walked).toEqual(["100", "99", "10", "9"])
  })
  it("keeps filters and summary equivalent, and renders original details", async () => {
    const filters = { search: "猫 %_", appVersion: "a".repeat(40), context: "send" }
    const list = await source.list(filters)
    const summary = await source.summarize({ ...filters, asOf: list.asOf })
    expect(list.items).toHaveLength(3)
    expect(summary.submissions).toBe("3")
    expect(summary.daily[0].submissions).toBe("3")
    const detail = await source.get(list.items[0].id)
    expect(detail?.detail).toHaveLength(10000)
    expect(detail?.message).toBe("<script>alert(1)</script>")
    expect((await prod.get(list.items[0].id))?.title).toContain("production")
    expect((await source.summarize({})).contexts).toContainEqual({
      context: null,
      submissions: "2",
    })
  })
  it("treats percent and underscore search characters literally", async () => {
    const inserted = await admin.query(
      "INSERT INTO error_reports (title, message, report_environment, created_at) VALUES ('staging 猫 ab', 'x', 'staging', $1), ('staging 猫 %x', 'x', 'staging', $1) RETURNING id::text",
      [time + ".123456Z"],
    )
    try {
      for (const [search, expected] of [
        ["猫 %", 6],
        ["猫 %_", 5],
      ] as const) {
        const page = await source.list({ search })
        expect(page.items).toHaveLength(expected)
        expect(page.items.every((item) => item.title.includes(search))).toBe(true)
        expect((await source.summarize({ search, asOf: page.asOf })).submissions).toBe(
          String(expected),
        )
      }
    } finally {
      await admin.query("DELETE FROM error_reports WHERE id = ANY($1::bigint[])", [
        inserted.rows.map((row) => row.id),
      ])
    }
  })
  it("includes the exact from boundary and excludes the exact to boundary", async () => {
    for (const [range, expected] of [
      [{ from: daysFromTime(-10), to: daysFromTime(-9) }, ["100", "99", "10", "9"]],
      [{ from: daysFromTime(-11), to: daysFromTime(-10) }, []],
    ] as const) {
      const page = await source.list(range)
      expect(page.items.map((item) => item.id)).toEqual(expected)
      expect((await source.summarize({ ...range, asOf: page.asOf })).submissions).toBe(
        String(expected.length),
      )
    }
  })
  it("applies retention and provenance to direct details and excludes future commits at the cutoff", async () => {
    const excluded = await admin.query(
      "SELECT id::text FROM error_reports WHERE title IN ('expired','unclassified','wrong')",
    )
    for (const row of excluded.rows) expect(await source.get(row.id)).toBeNull()
    expect(await source.get("42")).toBeNull()
    const first = await source.list({ limit: 2 })
    await admin.query(
      "INSERT INTO error_reports(title,message,report_environment) VALUES ('new','x','staging')",
    )
    expect((await source.summarize({ asOf: first.asOf })).submissions).toBe("5")
    expect((await source.list({})).items[0].title).toBe("new")
  })
  it.each([
    "INSERT INTO error_reports(title,message) VALUES('x','x')",
    "UPDATE error_reports SET title='x'",
    "DELETE FROM error_reports",
    "CREATE TABLE public.forbidden(id int)",
    "SELECT * FROM events",
    "SELECT * FROM paylink_events",
    "SELECT * FROM cloud_console_policy",
    "SELECT * FROM error_reports",
    "UPDATE cloud_console_error_reports SET title='x'",
  ])("denies reader privilege: %s", async (sql) => {
    // The read-only session default is user-changeable; assert the privilege check behind it.
    const session = await reader.connect()
    try {
      await session.query("SET default_transaction_read_only = off")
      await expect(session.query(sql)).rejects.toMatchObject({
        code: expect.stringMatching(/^(42501|55000)$/),
      })
    } finally {
      session.release(true)
    }
  })
  it("cannot create temporary objects even after lifting its read-only default", async () => {
    const session = await reader.connect()
    try {
      await session.query("SET default_transaction_read_only = off")
      await expect(session.query("CREATE TEMP TABLE injected (id int)")).rejects.toMatchObject({
        code: "42501",
      })
    } finally {
      session.release(true)
    }
  })
  it("replays migrations over existing reports and records a representative plan", async () => {
    const count = (await source.summarize({})).submissions
    const migrations = migrationQueries()
    for (let i = 0; i < 2; i++) {
      for (const sql of migrations) await admin.query(sql)
    }
    expect((await source.summarize({})).submissions).toBe(count)
    expect(
      (
        await reader.query(
          "SELECT has_table_privilege(current_user, 'cloud_console_error_reports', 'UPDATE') AS allowed",
        )
      ).rows[0].allowed,
    ).toBe(false)
    const plan = await reader.query(
      "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT id FROM cloud_console_error_reports WHERE report_environment='staging' AND created_at >= now()-interval '7 days' ORDER BY created_at DESC,id DESC LIMIT 51",
    )
    expect(plan.rows[0]["QUERY PLAN"][0]["Execution Time"]).toBeLessThan(3000)
    if (process.env.CLOUD_CONSOLE_PLAN_PATH)
      writeFileSync(process.env.CLOUD_CONSOLE_PLAN_PATH, JSON.stringify(plan.rows, null, 2))
  })
})

// The same public contract also runs against a non-SQL source.
import { sourceContract } from "../sourceContract.js"
sourceContract("Postgres", source, "staging")
