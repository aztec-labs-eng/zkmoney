/**
 * Runs the deploy-time runner, src/db/migrate.ts, as its own process: it must submit the concurrent
 * index file outside a transaction, replay cleanly, keep existing reports on upgrade, and stop on an
 * invalid index until the operator drops it.
 */
import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  copyText,
  migrate as applyMigrations,
  sql,
  testDatabaseUrl,
} from "../support/provisioner.js"

const packageRoot = fileURLToPath(new URL("../..", import.meta.url))
const index = "public.error_reports_environment_created_id_idx"

function migrate(database: string): Promise<{ code: number; output: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: testDatabaseUrl(database) }
  delete env.OBSIDION_TIER
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      // Workspace packages from source: CI3 does not build their dist before the tests.
      ["--conditions=source", "--import", "tsx", "src/db/migrate.ts"],
      { cwd: packageRoot, env, timeout: 60_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0
        resolve({ code, output: stdout + stderr })
      },
    )
  })
}

/** A clean exit, with the runner's output as the failure message. */
const succeeded = (run: { code: number; output: string }) => expect(run.code, run.output).toBe(0)

const query = async (database: string, select: string) => (await copyText(database, select)).trim()
const indexState = (database: string) =>
  query(
    database,
    `SELECT indisvalid AND indisready FROM pg_index WHERE indexrelid = '${index}'::regclass`,
  )

describe("migration runner", () => {
  it("installs the read model on a fresh database and replays it", async () => {
    await sql("postgres", "CREATE DATABASE runner_fresh")
    const first = await migrate("runner_fresh")
    succeeded(first)
    expect(first.output).toContain("Migration 011a_cloud_console_index.sql applied")
    expect(first.output).toContain("All migrations complete")
    succeeded(await migrate("runner_fresh"))
    expect(await indexState("runner_fresh")).toBe("t")
    expect(
      await query(
        "runner_fresh",
        "SELECT to_regclass('public.cloud_console_error_reports') IS NOT NULL",
      ),
    ).toBe("t")
  }, 60_000)

  it("upgrades a database with existing reports without changing them", async () => {
    await sql("postgres", "CREATE DATABASE runner_upgrade")
    await applyMigrations("runner_upgrade", "008_error_report_delivery.sql")
    await sql(
      "runner_upgrade",
      `INSERT INTO error_reports (title, message, report_environment, created_at, posthog_next_attempt_at)
       VALUES ('staging', 'x', 'staging', '2026-08-03T10:00:00Z', '2026-08-03T10:00:00Z'),
              ('legacy', 'x', NULL, DEFAULT, DEFAULT)`,
    )
    // Later migrations add columns; the upgrade must leave the values that already exist unchanged.
    // The classified row's times are on the hour, as 023a leaves them; the unclassified row keeps
    // its exact ones (errorReportHour.pg.test.ts covers the rest of 023a).
    const columns = await query(
      "runner_upgrade",
      "SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'error_reports'::regclass AND attnum > 0 AND NOT attisdropped",
    )
    const reports = `SELECT row_to_json(r) FROM (SELECT ${columns} FROM error_reports ORDER BY id) r`
    const before = await query("runner_upgrade", reports)
    succeeded(await migrate("runner_upgrade"))
    expect(await query("runner_upgrade", reports)).toBe(before)
    expect(await indexState("runner_upgrade")).toBe("t")
  }, 60_000)

  it("stops on an invalid index and succeeds after the index is dropped concurrently", async () => {
    await sql("postgres", "CREATE DATABASE runner_invalid")
    succeeded(await migrate("runner_invalid"))
    // index.test.ts produces a real interrupted build; here the flag alone models its result.
    await sql(
      "runner_invalid",
      `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '${index}'::regclass`,
    )
    const failed = await migrate("runner_invalid")
    expect(failed.code).toBe(1)
    expect(failed.output).toContain("cloud-console index is invalid")
    await sql("runner_invalid", `DROP INDEX CONCURRENTLY ${index}`)
    succeeded(await migrate("runner_invalid"))
    expect(await indexState("runner_invalid")).toBe("t")
  }, 60_000)
})
