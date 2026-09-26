/**
 * Helpers for provider tests on the disposable server globalSetup starts: extra databases, the
 * reader provisioner's own SQL and script, and psql inside the container.
 */
import {
  type ChildProcessWithoutNullStreams,
  execFile,
  execFileSync,
  spawn,
} from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import pg from "pg"

const serverUrl = process.env.ZKMONEY_API_TEST_DATABASE_URL
const container = process.env.ZKMONEY_API_TEST_DB_CONTAINER
if (!serverUrl || !container) {
  throw new Error("Run provider tests through vitest.pg.config.ts so globalSetup owns the database")
}

/** Superuser URL for `database` on the disposable server. */
export function testDatabaseUrl(database: string): string {
  const url = new URL(serverUrl!)
  url.pathname = `/${database}`
  return url.toString()
}

export function readerUrl(role: string, password: string, database: string): string {
  const url = new URL(testDatabaseUrl(database))
  url.username = role
  url.password = password
  return url.toString()
}

export const scriptPath = new URL(
  "../../../../../iac/scripts/cloud-console-reader.sh",
  import.meta.url,
)
/** The provisioner's Python SQL generator. */
export const generator = readFileSync(scriptPath, "utf8")
  .split("python3 - <<'PY'\n")[1]
  .split("\nPY")[0]

/** The SQL the provisioner feeds psql for one reader. The script's own psql/TLS handling is not exercised. */
export function provisionerSql(input: {
  database: string
  environment: string
  role: string
  password: string
}): Buffer {
  return execFileSync("python3", ["-c", generator], {
    env: {
      ...process.env,
      PGHOST: "localhost",
      PGDATABASE: input.database,
      VERIFIED_REPORT_ENVIRONMENT: input.environment,
      CLOUD_CONSOLE_READER_ROLE: input.role,
      CLOUD_CONSOLE_READER_PASSWORD: input.password,
    },
  })
}

export interface ProvisionerRun {
  status: number | null
  stdout: string
  stderr: string
}

let psqlShim: string | undefined

/**
 * Runs the provisioner script with a `psql` on PATH that runs the container's psql over its trusted
 * socket as PGUSER. The script's TLS settings are not exercised.
 */
export function runProvisioner(
  env: Record<string, string | undefined>,
  started?: (child: ChildProcessWithoutNullStreams) => void,
): Promise<ProvisionerRun> {
  if (!psqlShim) {
    const dir = mkdtempSync(join(tmpdir(), "zkmoney-api-psql-"))
    process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(
      join(dir, "psql"),
      `#!/bin/sh\nexec docker exec -i -e PGUSER -e PGDATABASE ${container} psql "$@"\n`,
      { mode: 0o755 },
    )
    psqlShim = dir
  }
  return new Promise((resolve, reject) => {
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(PG|CLOUD_CONSOLE_|VERIFIED_)/.test(key)),
    )
    // Its own process group, so a test can signal the script and its children together.
    const child = spawn("bash", [scriptPath.pathname], {
      env: { ...inherited, PATH: `${psqlShim}:${process.env.PATH}`, ...env },
      detached: true,
    })
    started?.(child)
    const output = { stdout: "", stderr: "" }
    child.stdout.on("data", (data) => (output.stdout += data))
    child.stderr.on("data", (data) => (output.stderr += data))
    child.on("error", reject)
    child.on("close", (status) => resolve({ status, ...output }))
  })
}

/** Provisioner inputs for `database` on the disposable server. */
export function provisionerEnv(input: {
  database: string
  environment: string
  role: string
  password: string
  admin?: string
}): Record<string, string> {
  return {
    VERIFIED_REPORT_ENVIRONMENT: input.environment,
    PGHOST: "localhost",
    PGDATABASE: input.database,
    PGUSER: input.admin ?? "postgres",
    PGSSLROOTCERT: "/dev/null",
    CLOUD_CONSOLE_READER_ROLE: input.role,
    CLOUD_CONSOLE_READER_PASSWORD: input.password,
  }
}

/** Runs SQL through the container's psql as `user`; the image trusts socket logins. */
export function psql(user: string, database: string, input: Buffer | string): string {
  return execFileSync("docker", psqlArgs(user, database), {
    input,
    stdio: ["pipe", "pipe", "pipe"],
  }).toString()
}

const psqlArgs = (user: string, database: string) => [
  "exec",
  "-i",
  container!,
  "psql",
  "--no-psqlrc",
  "-U",
  user,
  "-d",
  database,
  "-v",
  "ON_ERROR_STOP=1",
]

export function psqlAsync(user: string, database: string, input: Buffer | string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "docker",
      psqlArgs(user, database),
      { timeout: 15000 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr, { cause: error }))
        else resolve(stdout)
      },
    )
    child.stdin!.end(input)
  })
}

export function migrationQueries(through?: string): string[] {
  const dir = new URL("../../src/db/migrations/", import.meta.url)
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && (through === undefined || f <= through))
    .sort()
    .map((f) => readFileSync(new URL(f, dir), "utf8"))
}

export function migrationsSql(through?: string): string {
  return migrationQueries(through).join("\n")
}

/** Creates `database` with the full chain applied twice, one query per file like migrate.ts. */
export async function createReportDatabase(
  database: string,
  reader?: { environment: string; role: string; password: string },
): Promise<void> {
  psql("postgres", "postgres", `CREATE DATABASE ${database}`)
  const pool = new pg.Pool({ connectionString: testDatabaseUrl(database) })
  try {
    for (let pass = 0; pass < 2; pass++) {
      for (const sql of migrationQueries()) await pool.query(sql)
    }
  } finally {
    await pool.end()
  }
  if (reader) psql("postgres", database, provisionerSql({ database, ...reader }))
}
