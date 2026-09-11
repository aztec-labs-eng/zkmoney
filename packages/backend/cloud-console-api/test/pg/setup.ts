import { execFileSync } from "node:child_process"
import pg from "pg"
import { adminUrl, container, migrationsSql, provisionerSql, psql } from "./provisioner.js"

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
  const pool = new pg.Pool({
    connectionString: adminUrl + "postgres",
    connectionTimeoutMillis: 1000,
  })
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
    await pool.query("CREATE ROLE zkmoney_reporting")
    const migrations = migrationsSql()
    for (const environment of ["staging", "production"]) {
      await pool.query(`CREATE DATABASE ${environment}`)
      const db = new pg.Pool({ connectionString: adminUrl + environment })
      try {
        for (let pass = 0; pass < 2; pass++) await db.query(migrations)
      } finally {
        await db.end()
      }
      psql(
        "postgres",
        environment,
        provisionerSql({
          database: environment,
          environment,
          role: `cloud-console-error-report-reader-${environment}`,
          password: `${environment}-reader`,
        }),
      )
    }
  } finally {
    await pool.end()
  }
}
export async function teardown() {
  execFileSync("docker", ["rm", "-f", container])
}
