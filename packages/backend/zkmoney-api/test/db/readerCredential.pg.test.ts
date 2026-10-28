/**
 * The provisioner sends PostgreSQL a SCRAM-SHA-256 verifier instead of the reader password. Logins
 * here use SCRAM: node-pg connects through the published port and libpq connects to the container's
 * own address, never the container's trusted loopback. A wrong password must fail on both paths.
 */
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import pg from "pg"
import { beforeAll, describe, expect, it } from "vitest"
import { createReportDatabase, generator, provisionerSql, psql, readerUrl } from "../support/provisioner.js"

const contractSettings: Record<string, string> = JSON.parse(
  readFileSync(
    new URL("../../src/db/cloud-console-read-contract.v1.json", import.meta.url),
    "utf8",
  ),
).reader.settings

const container = process.env.ZKMONEY_API_TEST_DB_CONTAINER!
const database = "credential"
const role = (suffix: string) => `cloud-console-error-report-reader-credential-${suffix}`
const verifierPattern =
  /PASSWORD 'SCRAM-SHA-256\$4096:([A-Za-z0-9+/]{22}==)\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}='/

function provision(name: string, password: string, target = database): string {
  const sql = provisionerSql({ database: target, environment: "staging", role: name, password })
  psql("postgres", target, sql)
  return sql.toString()
}

/** node-pg SCRAM login through the published port; returns the SQLSTATE on failure. */
async function nodeLogin(name: string, password: string, target = database): Promise<string> {
  const client = new pg.Client({ connectionString: readerUrl(name, password, target) })
  try {
    await client.connect()
    return (await client.query("SELECT current_user AS user")).rows[0].user
  } catch (error) {
    return (error as { code?: string }).code ?? String(error)
  } finally {
    await client.end().catch(() => undefined)
  }
}

/** libpq SCRAM login to the container's own address; credentials travel only in the environment. */
function libpqLogin(name: string, password: string, target = database): string {
  const result = spawnSync(
    "docker",
    [
      "exec",
      "-e",
      "PGPASSWORD",
      "-e",
      "PGUSER",
      "-e",
      "PGDATABASE",
      container,
      "sh",
      "-c",
      'psql -X -h "$(hostname -i | cut -d " " -f 1)" -Atc "SELECT current_user"',
    ],
    { env: { ...process.env, PGPASSWORD: password, PGUSER: name, PGDATABASE: target } },
  )
  return result.status === 0 ? result.stdout.toString().trim() : result.stderr.toString()
}

beforeAll(() => createReportDatabase(database), 60_000)

describe("reader credential", () => {
  it("emits a fresh-salted SCRAM verifier and never the password", () => {
    const password = `quote'double"back\\slash$dollar ${randomUUID()}`
    const input = { database, environment: "staging", role: role("sql"), password }
    const [first, second] = [provisionerSql(input).toString(), provisionerSql(input).toString()]
    for (const sql of [first, second]) {
      expect(sql).not.toContain(password)
      expect(sql).not.toContain(password.replaceAll("'", "''"))
      expect(sql).toMatch(verifierPattern)
    }
    expect(first.match(verifierPattern)![1]).not.toBe(second.match(verifierPattern)![1])
  })

  it("stores the emitted verifier, authenticates it and rotates it", async () => {
    const name = role("rotation")
    const [old, current] = [`old-${randomUUID()}`, `current-${randomUUID()}`]
    const sql = provision(name, old)
    const stored = psql(
      "postgres",
      database,
      `COPY (SELECT rolpassword FROM pg_authid WHERE rolname = '${name}') TO STDOUT`,
    ).trim()
    expect(sql).toContain(`PASSWORD '${stored}'`)
    expect(await nodeLogin(name, old)).toBe(name)
    expect(await nodeLogin(name, current)).toBe("28P01")

    provision(name, current)
    expect(await nodeLogin(name, current)).toBe(name)
    expect(await nodeLogin(name, old)).toBe("28P01")
    expect(libpqLogin(name, current)).toBe(name)
    expect(libpqLogin(name, old)).toContain("password authentication failed")
  })

  // libpq applies PostgreSQL's SASLprep before hashing, so a login proves the provisioner prepared
  // the password the same way, including the cases where PostgreSQL falls back to the raw password.
  it.each([
    ["ASCII punctuation", `quote'double"back\\slash$dollar`],
    ["ASCII control characters", "tab\there bell\u0007"],
    ["precomposed accent", "café-composed"],
    ["combining accent, composed by NFKC", "café-decomposed"],
    ["non-ASCII spaces, mapped to space", "no break​space"],
    ["soft hyphen, mapped to nothing", "soft­hyphen"],
    ["compatibility ligature and numeral", "ﬁnance-Ⅸ"],
    ["right-to-left only", "אבג"],
    ["mixed direction, used unchanged", "אabc"],
    ["prohibited control after preparation, used unchanged", "café\u0007"],
    ["unassigned in Unicode 3.2, used unchanged", "emoji-\u{1F600}"],
    ["newer compatibility character, used unchanged", "square-\u{1F130}"],
    ["prohibited before NFKC but not after, used unchanged", "e\u0340-grave"],
    ["only characters mapped to nothing, used unchanged", "­­"],
  ])("authenticates %s over libpq SCRAM", (_label, password) => {
    const name = role(randomUUID().slice(0, 8))
    const sql = provision(name, password)
    expect(sql).not.toContain(password)
    expect(sql).not.toContain(password.replaceAll("'", "''"))
    expect(libpqLogin(name, password)).toBe(name)
    expect(libpqLogin(name, `${password}x`)).toContain("password authentication failed")
  })

  it("refuses a password that is not valid UTF-8 before printing any SQL", () => {
    const script = spawnSync(
      "bash",
      ["-c", 'CLOUD_CONSOLE_READER_PASSWORD="$(printf "\\377")" exec python3 -c "$GENERATOR"'],
      {
        env: {
          ...process.env,
          GENERATOR: generator,
          PGHOST: "localhost",
          PGDATABASE: database,
          VERIFIED_REPORT_ENVIRONMENT: "staging",
          CLOUD_CONSOLE_READER_ROLE: role("invalid"),
        },
      },
    )
    expect(script.status).toBe(1)
    expect(script.stdout.toString()).toBe("")
    expect(script.stderr.toString()).toContain("The reader password must be valid UTF-8")
  })

  it("leaves a reprovisioned login usable: expiry cleared, zero connection limit refused, positive limit kept", async () => {
    const name = role("usable")
    const passwords = Array.from({ length: 4 }, (_, i) => `usable-${i}-${randomUUID()}`)
    const state = () =>
      psql(
        "postgres",
        database,
        `COPY (SELECT rolvaliduntil, rolconnlimit, rolpassword FROM pg_authid WHERE rolname = '${name}') TO STDOUT`,
      ).split("\t")
    provision(name, passwords[0])
    expect(state().slice(0, 2)).toEqual(["infinity", "-1"])
    psql("postgres", database, `ALTER ROLE "${name}" VALID UNTIL '2000-01-01'`)
    expect(await nodeLogin(name, passwords[0])).toBe("28P01")
    provision(name, passwords[1])
    expect(state()[0]).toBe("infinity")
    expect(await nodeLogin(name, passwords[1])).toBe(name)
    psql("postgres", database, `ALTER ROLE "${name}" VALID UNTIL '2999-01-01'`)
    provision(name, passwords[2])
    expect(state()[0]).toBe("infinity")

    psql("postgres", database, `ALTER ROLE "${name}" CONNECTION LIMIT 0`)
    expect(await nodeLogin(name, passwords[2])).toBe("53300")
    const refused = state()
    expect(() => provision(name, passwords[3])).toThrow(/CONNECTION LIMIT 0/)
    expect(state()).toEqual(refused)
    psql("postgres", database, `ALTER ROLE "${name}" CONNECTION LIMIT 2`)
    provision(name, passwords[3])
    expect(state()[1]).toBe("2")
    expect(await nodeLogin(name, passwords[3])).toBe(name)
  })

  it("replaces database-specific reader settings so a new login runs with the contract's settings", async () => {
    const target = "credential_settings"
    await createReportDatabase(target)
    const name = role("settings")
    const password = `settings-${randomUUID()}`
    provision(name, password, target)
    const effective = async () => {
      const client = new pg.Client({ connectionString: readerUrl(name, password, target) })
      await client.connect()
      try {
        const rows = await client.query(
          "SELECT name, current_setting(name) AS value FROM unnest($1::text[]) AS name",
          [Object.keys(contractSettings)],
        )
        return Object.fromEntries(rows.rows.map(({ name, value }) => [name, value]))
      } finally {
        await client.end()
      }
    }
    expect(await effective()).toEqual(contractSettings)

    for (const setting of [
      "default_transaction_read_only = off",
      "statement_timeout = 0",
      "log_statement = 'all'",
      "log_min_duration_statement = 0",
      "log_min_error_statement = 'error'",
      "log_parameter_max_length = -1",
      "log_statement_sample_rate = 1",
    ])
      psql("postgres", "postgres", `ALTER ROLE "${name}" IN DATABASE ${target} SET ${setting}`)
    psql("postgres", "postgres", `ALTER ROLE "${name}" SET search_path = 'pg_catalog'`)
    psql("postgres", "postgres", `ALTER DATABASE ${target} SET log_statement = 'all'`)
    expect(await effective()).toMatchObject({ log_statement: "all", statement_timeout: "0" })

    provision(name, password, target)
    expect(await effective()).toEqual(contractSettings)
    const stored = psql(
      "postgres",
      target,
      `COPY (SELECT setdatabase, unnest(setconfig) FROM pg_db_role_setting WHERE setrole = (SELECT oid FROM pg_roles WHERE rolname = '${name}')) TO STDOUT`,
    )
    expect(stored.trim().split("\n").sort()).toEqual(
      Object.entries(contractSettings)
        .map(([key, value]) => `0\t${key}=${value}`)
        .sort(),
    )
  }, 60_000)

  it("keeps the password out of the server log with statement, duration and error logging on", async () => {
    const target = "credential_logging"
    await createReportDatabase(target)
    for (const setting of [
      "log_statement = 'all'",
      "log_min_duration_statement = 0",
      "log_min_error_statement = 'error'",
    ])
      psql("postgres", "postgres", `ALTER DATABASE ${target} SET ${setting}`)
    const marker = `logging-control-${randomUUID()}`
    psql("postgres", target, `SELECT '${marker}'`)

    const name = role("logging")
    const [kept, rejected] = [`kept-${randomUUID()}`, `rejected-${randomUUID()}`]
    const keptSql = provision(name, kept, target)
    // A later audit failure rolls back the rotation after ALTER ROLE ran inside the transaction.
    psql(
      "postgres",
      target,
      "CREATE TABLE public.logging_leak (value text); GRANT SELECT ON public.logging_leak TO PUBLIC",
    )
    expect(() => provision(name, rejected, target)).toThrow(/beyond the projection/)
    expect(await nodeLogin(name, kept, target)).toBe(name)
    expect(await nodeLogin(name, rejected, target)).toBe("28P01")

    const logs = spawnSync("docker", ["logs", container])
    const log = logs.stdout.toString() + logs.stderr.toString()
    expect(log).toContain(marker)
    expect(log).toContain("Reader holds privileges beyond the projection")
    expect(log).not.toContain(kept)
    expect(log).not.toContain(rejected)
    // log_statement = 'all' records the ALTER ROLE statement, so the verifier itself is logged.
    const verifier = keptSql.match(/PASSWORD '(SCRAM-SHA-256\$[^']+)'/)![1]
    expect(log).toContain(verifier)
  }, 60_000)
})
