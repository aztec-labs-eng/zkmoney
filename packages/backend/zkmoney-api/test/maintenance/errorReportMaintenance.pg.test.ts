import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import pg from "pg"
import {
  MAINTENANCE_LOCKS,
  classifyErrorReports,
  previewReportClassification,
  purgeErrorReports,
} from "../../src/maintenance/errorReports.js"
import { runMaintenance } from "../../src/maintenance/errorReportsCli.js"
import { createReportDatabase, testDatabaseUrl } from "../support/provisioner.js"

// A database of its own: these tests delete, classify and remove the policy row.
const database = "report_maintenance"
const url = testDatabaseUrl(database)
let pool: pg.Pool

beforeAll(async () => {
  await createReportDatabase(database)
  pool = new pg.Pool({ connectionString: url, statement_timeout: 5000 })
})
afterAll(async () => {
  await pool?.end()
})
beforeEach(async () => {
  await pool.query("TRUNCATE error_reports RESTART IDENTITY")
  await setPolicy("staging")
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function setPolicy(environment: "staging" | "production" | null) {
  await pool.query("DELETE FROM cloud_console_policy")
  if (environment)
    await pool.query("INSERT INTO cloud_console_policy VALUES (true, $1)", [environment])
}

// A non-null env lets the snapshots show that maintenance leaves that column unchanged.
async function insert(title: string, environment: string | null, age: string, count = 1) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO error_reports(title, message, report_environment, created_at, env)
     SELECT $1::text, 'x', $2::text, statement_timestamp() - $3::interval, '{"os":"macos"}'::jsonb
     FROM generate_series(1, $4::int)
     RETURNING id::text`,
    [title, environment, age, count],
  )
  return rows.map((row) => row.id)
}

async function snapshot() {
  const { rows } = await pool.query("SELECT * FROM error_reports ORDER BY id")
  return rows
}

const titles = async (relation: string) =>
  (await pool.query<{ title: string }>(`SELECT title FROM ${relation} ORDER BY id`)).rows.map(
    (row) => row.title,
  )

function cli(tier: string) {
  vi.stubEnv("OBSIDION_TIER", tier)
  vi.stubEnv("OBSIDION_SECRETS_SOURCE", "env")
  vi.stubEnv("DATABASE_URL", url)
  const log = vi.spyOn(console, "log").mockImplementation(() => {})
  return () => log.mock.calls.map(([line]) => JSON.parse(line as string))
}

describe("Postgres report purge", () => {
  it("hides expired reports before any purge and deletes only bounded expired rows", async () => {
    await insert("expired", "staging", "91 days", 3)
    await insert("expired", null, "91 days")
    await insert("expired", "production", "91 days")
    await insert("retained", "staging", "1 hour")
    expect(await titles("cloud_console_error_reports")).toEqual(["retained"])

    const result = await purgeErrorReports(pool, { batchSize: 2, maxBatches: 2, log: () => {} })
    expect(result).toMatchObject({ outcome: "complete", rows: 4, batches: 2, exhausted: true })
    expect(await titles("error_reports")).toEqual(["expired", "retained"])

    expect(await purgeErrorReports(pool, { log: () => {} })).toMatchObject({
      rows: 1,
      exhausted: false,
    })
    expect(await titles("error_reports")).toEqual(["retained"])
  })

  it("never deletes a report the read view still shows", async () => {
    await insert("inside", "staging", "90 days -1 minute")
    await insert("outside", "staging", "90 days 1 minute")
    const visible = await titles("cloud_console_error_reports")
    expect(visible).toEqual(["inside"])

    await purgeErrorReports(pool, { log: () => {} })
    expect(await titles("error_reports")).toEqual(["inside"])
    expect(await titles("cloud_console_error_reports")).toEqual(visible)
  })

  it("yields to a purge holding the advisory lock", async () => {
    await insert("expired", "staging", "91 days", 2)
    const other = new pg.Client({ connectionString: url })
    await other.connect()
    try {
      await other.query("SELECT pg_advisory_lock($1)", [MAINTENANCE_LOCKS.retention])
      expect(await purgeErrorReports(pool, { log: () => {} })).toMatchObject({
        outcome: "busy",
        rows: 0,
      })
      expect(await titles("error_reports")).toEqual(["expired", "expired"])
    } finally {
      await other.end()
    }
    expect((await purgeErrorReports(pool, { log: () => {} })).rows).toBe(2)
  })

  it("skips rows locked by other work and deletes them on a later run", async () => {
    const [locked] = await insert("expired", "staging", "91 days", 3)
    const other = new pg.Client({ connectionString: url })
    await other.connect()
    try {
      await other.query("BEGIN")
      await other.query("SELECT id FROM error_reports WHERE id = $1 FOR UPDATE", [locked])
      expect(await purgeErrorReports(pool, { log: () => {} })).toMatchObject({
        rows: 2,
        exhausted: false,
      })
      await other.query("COMMIT")
    } finally {
      await other.end()
    }
    expect((await pool.query("SELECT id::text FROM error_reports")).rows).toEqual([{ id: locked }])
    expect((await purgeErrorReports(pool, { log: () => {} })).rows).toBe(1)
  })
})

describe("Postgres maintenance CLI", () => {
  it("previews without changing any row", async () => {
    await insert("expired", "staging", "91 days", 2)
    await insert("legacy", null, "1 hour", 2)
    await insert("retained", "staging", "1 hour")
    const before = await snapshot()
    const { rows } = await pool.query("SELECT now() AS t, max(id)::text AS id FROM error_reports")
    const output = cli("staging")

    await runMaintenance(["purge", "--environment", "staging"])
    await runMaintenance([
      "classify",
      "--environment",
      "staging",
      "--from",
      new Date(rows[0].t.getTime() - 86_400_000).toISOString(),
      "--to",
      new Date(rows[0].t.getTime() + 1).toISOString(),
      "--max-id",
      rows[0].id,
    ])

    expect(await snapshot()).toEqual(before)
    expect(output()).toEqual([
      { action: "error_report_retention_preview", environment: "staging", expired: "2" },
      {
        action: "error_report_classification_preview",
        environment: "staging",
        eligible: "2",
        firstId: "3",
        lastId: "4",
      },
    ])
  })

  it("purges only with --execute and reports the remaining backlog", async () => {
    await insert("expired", "staging", "91 days", 2)
    await insert("retained", "staging", "1 hour")
    const output = cli("staging")

    await runMaintenance(["purge", "--environment", "staging", "--execute"])
    expect(await titles("error_reports")).toEqual(["retained"])
    expect(output()).toEqual([
      { action: "error_report_retention_preview", environment: "staging", expired: "2" },
      expect.objectContaining({ action: "error_report_retention", outcome: "complete", rows: 2 }),
      { action: "error_report_retention_remaining", environment: "staging", expired: "0" },
    ])
  })

  it.each([1, 2])("keeps the committed purge when count %i times out", async (failing) => {
    await insert("expired", "staging", "91 days", 3)
    await insert("retained", "staging", "1 hour")
    const output = cli("staging")
    const query = pg.Pool.prototype.query as (...args: unknown[]) => unknown
    let counts = 0
    vi.spyOn(pg.Pool.prototype, "query").mockImplementation(function (
      this: pg.Pool,
      ...args: unknown[]
    ) {
      if (String(args[0]).includes("count(*)") && ++counts === failing)
        return Promise.reject(Object.assign(new Error("statement timeout"), { code: "57014" }))
      return query.apply(this, args)
    } as never)

    await runMaintenance(["purge", "--environment", "staging", "--execute"])
    expect(await titles("error_reports")).toEqual(["retained"])
    const timedOut = { environment: "staging", outcome: "failed", pgCode: "57014" }
    expect(output()).toEqual([
      failing === 1
        ? { action: "error_report_retention_preview", ...timedOut }
        : { action: "error_report_retention_preview", environment: "staging", expired: "3" },
      expect.objectContaining({ action: "error_report_retention", outcome: "complete", rows: 3 }),
      failing === 2
        ? { action: "error_report_retention_remaining", ...timedOut }
        : { action: "error_report_retention_remaining", environment: "staging", expired: "0" },
    ])
  })

  it.each([null, "production"] as const)(
    "refuses a %s policy row without changing reports",
    async (policy) => {
      await insert("expired", "staging", "91 days")
      await setPolicy(policy)
      const before = await snapshot()
      cli("staging")
      await expect(
        runMaintenance(["purge", "--environment", "staging", "--execute"]),
      ).rejects.toThrow("Database provenance does not match selected environment")
      expect(await snapshot()).toEqual(before)
    },
  )

  it("refuses a tier that differs from the selected environment", async () => {
    await insert("expired", "staging", "91 days")
    const before = await snapshot()
    cli("prod")
    await expect(
      runMaintenance(["purge", "--environment", "staging", "--execute"]),
    ).rejects.toThrow("Deployment tier does not match selected environment")
    expect(await snapshot()).toEqual(before)
  })

  it("classifies the evidenced scope from an evidence file", async () => {
    await insert("legacy", null, "1 hour", 2)
    const { rows } = await pool.query("SELECT now() AS t, max(id)::text AS id FROM error_reports")
    const scope = {
      environment: "staging",
      from: new Date(rows[0].t.getTime() - 86_400_000).toISOString(),
      to: new Date(rows[0].t.getTime() + 1).toISOString(),
      maxId: rows[0].id,
    }
    const file = join(mkdtempSync(join(tmpdir(), "report-maintenance-")), "evidence.json")
    writeFileSync(
      file,
      JSON.stringify({
        ...scope,
        verifiedBy: "test operator",
        evidenceReferences: ["fixture provenance"],
        workersStoppedAt: new Date().toISOString(),
      }),
    )
    const output = cli("dev")

    const args = ["classify", "--environment", "staging", "--from", scope.from, "--to", scope.to]
    await runMaintenance([...args, "--max-id", scope.maxId, "--execute", "--evidence", file])
    expect(await titles("cloud_console_error_reports")).toEqual(["legacy", "legacy"])
    expect(output().at(-1)).toEqual({
      action: "error_report_classification_remaining",
      environment: "staging",
      eligible: "0",
      firstId: null,
      lastId: null,
    })
  })
})

describe("Postgres legacy classification", () => {
  async function scopeThroughNow() {
    const { rows } = await pool.query("SELECT now() AS t, max(id)::text AS id FROM error_reports")
    const scope = {
      environment: "staging" as const,
      from: new Date(rows[0].t.getTime() - 86_400_000).toISOString(),
      to: new Date(rows[0].t.getTime() + 1).toISOString(),
      maxId: rows[0].id as string,
    }
    const evidence = {
      ...scope,
      verifiedBy: "test operator",
      evidenceReferences: ["fixture provenance"],
      workersStoppedAt: new Date().toISOString(),
    }
    return { scope, evidence }
  }

  it("classifies only bounded NULL rows inside the evidenced scope and remains rerunnable", async () => {
    await insert("before-range", null, "2 days")
    await insert("in-scope", null, "1 hour", 3)
    await insert("classified", "production", "1 hour")
    const { scope, evidence } = await scopeThroughNow()
    await insert("after-max-id", null, "1 hour")
    const before = await snapshot()

    expect(await previewReportClassification(pool, scope)).toEqual({
      eligible: "3",
      firstId: "2",
      lastId: "4",
    })
    const first = await classifyErrorReports(pool, scope, evidence, {
      batchSize: 1,
      maxBatches: 1,
      log: () => {},
    })
    expect(first).toMatchObject({ rows: 1, exhausted: true })
    expect((await previewReportClassification(pool, scope)).eligible).toBe("2")
    await classifyErrorReports(pool, scope, evidence, { log: () => {} })
    expect((await classifyErrorReports(pool, scope, evidence, { log: () => {} })).rows).toBe(0)

    const after = await snapshot()
    expect(after.map((row) => [row.title, row.report_environment])).toEqual([
      ["before-range", null],
      ["in-scope", "staging"],
      ["in-scope", "staging"],
      ["in-scope", "staging"],
      ["classified", "production"],
      ["after-max-id", null],
    ])
    // Classification changes only the environment; delivery state stays dormant.
    expect(after.map(({ report_environment: _, ...row }) => row)).toEqual(
      before.map(({ report_environment: _, ...row }) => row),
    )
  })

  it("excludes a row another session holds and never overwrites its result", async () => {
    const [held] = await insert("legacy", null, "1 hour", 2)
    const { scope, evidence } = await scopeThroughNow()
    const other = new pg.Client({ connectionString: url })
    await other.connect()
    try {
      await other.query("BEGIN")
      await other.query(
        "UPDATE error_reports SET report_environment = 'production' WHERE id = $1",
        [held],
      )
      expect((await classifyErrorReports(pool, scope, evidence, { log: () => {} })).rows).toBe(1)
      await other.query("COMMIT")
    } finally {
      await other.end()
    }
    expect((await classifyErrorReports(pool, scope, evidence, { log: () => {} })).rows).toBe(0)
    expect(
      (await pool.query("SELECT report_environment FROM error_reports WHERE id = $1", [held]))
        .rows[0].report_environment,
    ).toBe("production")
  })

  it("refuses when the database policy differs from the verified scope", async () => {
    await insert("legacy", null, "1 hour")
    const { scope, evidence } = await scopeThroughNow()
    await setPolicy("production")
    const before = await snapshot()
    await expect(classifyErrorReports(pool, scope, evidence, { log: () => {} })).rejects.toThrow(
      "Database environment differs from verified scope",
    )
    await setPolicy(null)
    await expect(classifyErrorReports(pool, scope, evidence, { log: () => {} })).rejects.toThrow(
      "Database environment differs from verified scope",
    )
    expect(await snapshot()).toEqual(before)
  })
})
