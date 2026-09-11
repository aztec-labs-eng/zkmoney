import { afterAll, beforeAll, describe, expect, it } from "vitest"
import pg from "pg"
import {
  classifyErrorReports,
  previewReportClassification,
  purgeErrorReports,
} from "../../src/maintenance/errorReports.js"

let pool: pg.Pool
beforeAll(async () => {
  if (process.env.DATABASE_URL !== "postgres://postgres:postgres@localhost:5436/zkmoney_api_test") {
    throw new Error("Only the disposable globalSetup Docker database is allowed")
  }
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, statement_timeout: 5000 })
  await pool.query("TRUNCATE error_reports RESTART IDENTITY")
  await pool.query(
    "INSERT INTO cloud_console_policy VALUES(true, 'staging') ON CONFLICT(singleton) DO UPDATE SET report_environment='staging'",
  )
})
afterAll(async () => {
  await pool?.end()
})

describe("Postgres report retention", () => {
  it("hides expired details before purge and deletes only bounded expired rows", async () => {
    await pool.query(
      "INSERT INTO error_reports(title,message,report_environment,created_at) SELECT 'expired','x','staging',now()-interval '91 days' FROM generate_series(1,5)",
    )
    await pool.query(
      "INSERT INTO error_reports(title,message,report_environment) VALUES ('retained','x','staging')",
    )
    expect((await pool.query("SELECT id FROM cloud_console_error_reports")).rowCount).toBe(1)
    const result = await purgeErrorReports(pool, { batchSize: 2, maxBatches: 2, log: () => {} })
    expect(result.rows).toBe(4)
    expect((await pool.query("SELECT id FROM error_reports WHERE title='expired'")).rowCount).toBe(
      1,
    )
    expect((await pool.query("SELECT id FROM error_reports WHERE title='retained'")).rowCount).toBe(
      1,
    )
    await purgeErrorReports(pool, { log: () => {} })
    expect((await pool.query("SELECT id FROM error_reports WHERE title='expired'")).rowCount).toBe(
      0,
    )
  })
  it("classifies only bounded NULL rows with matched provenance and remains rerunnable", async () => {
    await pool.query(
      "INSERT INTO error_reports(title,message,created_at) SELECT 'legacy','x',now()-interval '1 hour' FROM generate_series(1,3)",
    )
    const now = (await pool.query("SELECT now() AS t, max(id)::text AS id FROM error_reports"))
      .rows[0]
    const scope = {
      environment: "staging" as const,
      from: new Date(now.t.getTime() - 86_400_000).toISOString(),
      to: now.t.toISOString(),
      maxId: now.id,
    }
    const evidence = {
      ...scope,
      verifiedBy: "test operator",
      evidenceReferences: ["fixture provenance"],
      workersStoppedAt: new Date().toISOString(),
    }
    expect((await previewReportClassification(pool, scope)).eligible).toBe("3")
    expect(
      (
        await classifyErrorReports(pool, scope, evidence, {
          batchSize: 1,
          maxBatches: 1,
          log: () => {},
        })
      ).rows,
    ).toBe(1)
    expect((await previewReportClassification(pool, scope)).eligible).toBe("2")
    await classifyErrorReports(pool, scope, evidence, { log: () => {} })
    expect((await classifyErrorReports(pool, scope, evidence, { log: () => {} })).rows).toBe(0)
    expect(
      (await pool.query("SELECT id FROM error_reports WHERE posthog_delivered_at IS NOT NULL"))
        .rowCount,
    ).toBe(0)
    await expect(
      classifyErrorReports(
        pool,
        { ...scope, environment: "production" },
        { ...evidence, environment: "production" },
        { log: () => {} },
      ),
    ).rejects.toThrow("Database environment differs from verified scope")
  })
})
