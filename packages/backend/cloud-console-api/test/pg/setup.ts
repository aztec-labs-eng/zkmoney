import { execFileSync } from "node:child_process"
import pg from "pg"
import { adminUrl, container, migrationQueries, provisionerSql, psql } from "./provisioner.js"

let fixtureId: string | undefined
const docker = (args: string[]) =>
  execFileSync("docker", args, { timeout: 15000 }).toString().trim()

function removeFixture() {
  if (fixtureId) {
    docker(["rm", "-f", fixtureId])
    fixtureId = undefined
  }
}

export async function setup() {
  if (docker(["ps", "-a", "--filter", `name=^/${container}$`, "--format", "{{.ID}}"])) {
    throw new Error(
      `Refusing to replace existing ${container}; verify its ownership and remove it before retrying`,
    )
  }
  try {
    fixtureId = docker([
      "create",
      "--name",
      container,
      "--label",
      "com.zkmoney.test-suite=cloud-console-api",
      "-e",
      "POSTGRES_PASSWORD=postgres",
      "-p",
      "127.0.0.1:5438:5432",
      "--tmpfs",
      "/var/lib/postgresql/data",
      "postgres:16-alpine",
    ])
    docker(["start", fixtureId])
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
      const migrations = migrationQueries()
      for (const environment of ["staging", "production"]) {
        await pool.query(`CREATE DATABASE ${environment}`)
        const db = new pg.Pool({ connectionString: adminUrl + environment })
        try {
          for (let pass = 0; pass < 2; pass++) {
            for (const sql of migrations) await db.query(sql)
          }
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
  } catch (error) {
    try {
      removeFixture()
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Postgres setup and cleanup failed for fixture ${fixtureId}`,
      )
    }
    throw new Error("Postgres setup failed; any created fixture was removed", { cause: error })
  }
}
export async function teardown() {
  removeFixture()
}
