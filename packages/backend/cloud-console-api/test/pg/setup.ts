import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import pg from "pg"

const container = "cloud-console-test-db"
export const adminUrl = "postgres://postgres:postgres@localhost:5438/postgres"
export async function setup() {
  execFileSync("docker", [
    "run",
    "-d",
    "--name",
    container,
    "-e",
    "POSTGRES_PASSWORD=postgres",
    "-p",
    "127.0.0.1:5438:5432",
    "--tmpfs",
    "/var/lib/postgresql/data",
    "postgres:16-alpine",
  ])
  const pool = new pg.Pool({ connectionString: adminUrl, connectionTimeoutMillis: 1000 })
  try {
    let ready = false
    for (let i = 0; i < 60; i++) {
      try {
        await pool.query("SELECT 1")
        ready = true
        break
      } catch {
        await new Promise((r) => setTimeout(r, 250))
      }
    }
    if (!ready) throw new Error("Test Postgres did not start")
    await pool.query(
      `CREATE ROLE "cloud-console-error-report-reader-staging" LOGIN PASSWORD 'staging-reader'; CREATE ROLE "cloud-console-error-report-reader-production" LOGIN PASSWORD 'production-reader'; CREATE ROLE zkmoney_reporting;`,
    )
    for (const environment of ["staging", "production"]) {
      await pool.query(`CREATE DATABASE ${environment}`)
      const db = new pg.Pool({ connectionString: adminUrl.replace(/postgres$/, environment) })
      try {
        const dir = new URL("../../../zkmoney-api/src/db/migrations/", import.meta.url)
        const files = readdirSync(dir)
          .filter((f) => f.endsWith(".sql"))
          .sort()
        for (let pass = 0; pass < 2; pass++)
          for (const file of files) await db.query(readFileSync(new URL(file, dir), "utf8"))
        await db.query("INSERT INTO cloud_console_policy VALUES (true, $1)", [environment])
        await db.query(
          `REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO "cloud-console-error-report-reader-${environment}"; GRANT SELECT ON cloud_console_error_reports TO "cloud-console-error-report-reader-${environment}"`,
        )
      } finally {
        await db.end()
      }
    }
  } finally {
    await pool.end()
  }
}
export async function teardown() {
  execFileSync("docker", ["rm", "-f", container])
}
