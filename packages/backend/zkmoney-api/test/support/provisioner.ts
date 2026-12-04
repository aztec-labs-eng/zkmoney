/**
 * Helpers for provider tests on the disposable server globalSetup readies: extra databases, SQL run through node-pg,
 * and the reader provisioner's own SQL.
 */
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import pg from "pg"

const serverUrl = process.env.ZKMONEY_API_TEST_DATABASE_URL
if (!serverUrl) {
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

/** Runs `run` on a connection of its own to `database`, as the superuser. */
async function connected<T>(database: string, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: testDatabaseUrl(database) })
  await client.connect()
  try {
    return await run(client)
  } finally {
    await client.end()
  }
}

/** Runs `text` on `database` as the superuser, in one simple query as psql runs a line. */
export async function sql(database: string, text: string): Promise<void> {
  await connected(database, (client) => client.query(text))
}

const copyEscapes: Record<string, string> = { "\\": "\\\\", "\t": "\\t", "\n": "\\n", "\r": "\\r" }

/** `select`'s rows as `COPY (select) TO STDOUT` writes them: text values, tab-separated, \N for null, a row a line. */
export async function copyText(database: string, select: string): Promise<string> {
  const result = await connected(database, (client) =>
    client.query<unknown[]>({
      text: select,
      rowMode: "array",
      types: { getTypeParser: () => (value: string) => value },
    }),
  )
  return result.rows
    .map((row) =>
      row
        .map((v) => (v === null ? "\\N" : String(v).replace(/[\\\t\n\r]/g, (c) => copyEscapes[c])))
        .join("\t"),
    )
    .join("\n")
}

/**
 * Runs a psql script on `database` as `psql -v ON_ERROR_STOP=1` does, on one connection: its SQL as written, and a
 * one-line query ending in \gexec by running each value it returns. The provisioner's SQL uses no other psql command,
 * so any other refuses.
 */
export async function runPsqlScript(database: string, script: string): Promise<void> {
  await connected(database, async (client) => {
    let pending = ""
    for (const line of script.split("\n")) {
      const command = line.match(/^(.*)\\(\w+)\s*$/)
      if (!command) {
        pending += `${line}\n`
        continue
      }
      if (command[2] !== "gexec")
        throw new Error(`runPsqlScript: psql's \\${command[2]} is not supported`)
      if (pending.trim() && !pending.trim().endsWith(";")) {
        throw new Error("runPsqlScript: a \\gexec query must be one line of its own")
      }
      if (pending.trim()) await client.query(pending)
      pending = ""
      const generated = await client.query<unknown[]>({ text: command[1], rowMode: "array" })
      for (const row of generated.rows)
        for (const value of row) if (value !== null) await client.query(String(value))
    }
    if (pending.trim()) await client.query(pending)
  })
}

const scriptPath = new URL("../../../../../iac/scripts/cloud-console-reader.sh", import.meta.url)
/** The provisioner's Python SQL generator. */
const generator = readFileSync(scriptPath, "utf8").split("python3 - <<'PY'\n")[1].split("\nPY")[0]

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

export function migrationQueries(through?: string): string[] {
  const dir = new URL("../../src/db/migrations/", import.meta.url)
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && (through === undefined || f <= through))
    .sort()
    .map((f) => readFileSync(new URL(f, dir), "utf8"))
}

/** Applies the migrations through `through` to `database`, one query per file like migrate.ts. */
export async function migrate(database: string, through?: string): Promise<void> {
  await connected(database, async (client) => {
    for (const query of migrationQueries(through)) await client.query(query)
  })
}

/** Creates `database` with the full chain applied twice, one query per file like migrate.ts. */
export async function createReportDatabase(
  database: string,
  reader?: { environment: string; role: string; password: string },
): Promise<void> {
  await sql("postgres", `CREATE DATABASE ${database}`)
  await migrate(database)
  await migrate(database)
  if (reader) await runPsqlScript(database, provisionerSql({ database, ...reader }).toString())
}

/**
 * Drops `database` unforced, so Postgres waits for its sessions to close: a pool's end() resolves before the server
 * has closed its connections. WITH (FORCE) ends a session that is still closing, with an error that its pool throws.
 */
export async function dropDatabase(database: string): Promise<void> {
  await sql("postgres", `DROP DATABASE IF EXISTS ${database}`)
}
