import { afterAll, beforeAll, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import pg from "pg"
import {
  EnvironmentRegistry,
  type EnvironmentConfig,
  type DatabaseSecret,
} from "../../src/registry.js"

const name = "cloud-console-tls-test-db"
const directory = mkdtempSync(join(tmpdir(), "cloud-console-tls-"))
const adminUrl = "postgres://postgres:postgres@localhost:5442/postgres"
const admin = new pg.Pool({ connectionString: adminUrl })
const configs: EnvironmentConfig[] = ["staging", "production"].map((id) => ({
  id,
  label: id,
  enabled: true,
  reportEnvironment: id as "staging" | "production",
  region: "eu-west-2",
  parameter: `/fixture/${id}`,
}))
let registry: EnvironmentRegistry
const credentials = new Map<string, DatabaseSecret>()
let ca: string
let started = false
beforeAll(async () => {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      join(directory, "server.key"),
      "-out",
      join(directory, "server.crt"),
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
    ],
    { stdio: "ignore" },
  )
  ca = readFileSync(join(directory, "server.crt"), "utf8")
  execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--name",
      name,
      "-e",
      "POSTGRES_PASSWORD=postgres",
      "-p",
      "127.0.0.1:5442:5432",
      "--tmpfs",
      "/var/lib/postgresql/data",
      "postgres:16-alpine",
    ],
    { stdio: "ignore" },
  )
  started = true
  for (let attempt = 0; ; attempt++) {
    try {
      await admin.query("SELECT 1")
      break
    } catch (error) {
      if (attempt > 60) throw error
      await new Promise((done) => setTimeout(done, 250))
    }
  }
  for (const file of ["server.key", "server.crt"])
    execFileSync("docker", ["cp", join(directory, file), `${name}:/tmp/${file}`])
  execFileSync("docker", [
    "exec",
    name,
    "chown",
    "postgres:postgres",
    "/tmp/server.key",
    "/tmp/server.crt",
  ])
  execFileSync("docker", ["exec", name, "chmod", "600", "/tmp/server.key"])
  await admin.query("ALTER SYSTEM SET ssl_cert_file='/tmp/server.crt'")
  await admin.query("ALTER SYSTEM SET ssl_key_file='/tmp/server.key'")
  await admin.query("ALTER SYSTEM SET ssl=on")
  await admin.query("SELECT pg_reload_conf()")
  for (const config of configs) {
    await admin.query(`CREATE DATABASE ${config.id}`)
    await admin.query(`CREATE ROLE console_${config.id} LOGIN PASSWORD '${config.id}'`)
    const database = new pg.Pool({ connectionString: adminUrl.replace(/postgres$/, config.id) })
    try {
      await database.query(
        `CREATE TABLE cloud_console_error_reports (id bigint, created_at timestamptz, title text, message text, detail text, context text, platform text, app_version text, session_id text, user_agent text, report_environment text); GRANT SELECT ON cloud_console_error_reports TO console_${config.id}; REVOKE CREATE ON SCHEMA public FROM PUBLIC`,
      )
      await database.query(
        "INSERT INTO cloud_console_error_reports(id,created_at,title,message,report_environment) VALUES (1,now(),$1,'private',$1)",
        [config.id],
      )
      credentials.set(config.id, {
        version: "1",
        connectionString: `postgres://console_${config.id}:${config.id}@localhost:5442/${config.id}`,
        ca,
      })
    } finally {
      await database.end()
    }
  }
  registry = new EnvironmentRegistry(
    configs,
    { read: async (config) => credentials.get(config.id)! },
    Buffer.alloc(32, 1),
    undefined,
    undefined,
    0,
  )
})
afterAll(async () => {
  await registry?.close()
  await admin.end()
  if (started) execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" })
  rmSync(directory, { recursive: true, force: true })
})
it("verifies TLS, reconnects after actual password rotation and isolates an unavailable database", async () => {
  expect((await registry.environments()).map((environment) => environment.availability)).toEqual([
    "ready",
    "ready",
  ])
  for (const environment of ["staging", "production"])
    expect(
      (await registry.use(environment, "error-reports", (source) => source.get("1")))?.title,
    ).toBe(environment)
  await admin.query("ALTER ROLE console_staging PASSWORD 'rotated'")
  credentials.set("staging", {
    version: "2",
    connectionString: "postgres://console_staging:rotated@localhost:5442/staging",
    ca,
  })
  expect((await registry.use("staging", "error-reports", (source) => source.get("1")))?.title).toBe(
    "staging",
  )
  expect(
    (await registry.use("production", "error-reports", (source) => source.get("1")))?.title,
  ).toBe("production")
  const oldLogin = new pg.Pool({
    connectionString: "postgres://console_staging:staging@localhost:5442/staging",
    ssl: { ca, rejectUnauthorized: true },
  })
  try {
    await expect(oldLogin.query("SELECT 1")).rejects.toMatchObject({ code: "28P01" })
  } finally {
    await oldLogin.end()
  }
  credentials.set("staging", {
    version: "3",
    connectionString: "postgres://console_staging:rotated@127.0.0.1:5442/staging",
    ca,
  })
  expect((await registry.environments()).map((environment) => environment.availability)).toEqual([
    "unavailable",
    "ready",
  ])
  credentials.set("staging", {
    version: "4",
    connectionString: "postgres://console_staging:rotated@localhost:5442/staging",
    ca,
  })
  expect((await registry.environments())[0].availability).toBe("ready")
  await admin.query("ALTER DATABASE staging ALLOW_CONNECTIONS false")
  await admin.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='staging'",
  )
  expect((await registry.environments()).map((environment) => environment.availability)).toEqual([
    "unavailable",
    "ready",
  ])
  await expect(
    registry.use("staging", "error-reports", (source) => source.get("1")),
  ).rejects.toThrow("unavailable")
  expect(
    (await registry.use("production", "error-reports", (source) => source.get("1")))?.title,
  ).toBe("production")
})
