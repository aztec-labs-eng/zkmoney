import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createReportDatabase,
  migrationsSql,
  provisionerEnv,
  provisionerSql,
  psql,
  psqlAsync,
  readerUrl,
  runProvisioner,
  scriptPath,
  testDatabaseUrl,
} from "../support/provisioner.js"

const superuserOnly = [
  "log_statement",
  "log_min_duration_statement",
  "log_min_error_statement",
  "log_parameter_max_length",
  "log_min_duration_sample",
  "log_statement_sample_rate",
]

const view = "cloud_console_error_reports"
const delegation = (reader: string) =>
  `SELECT has_table_privilege('${reader}', '${view}', 'SELECT WITH GRANT OPTION') OR has_any_column_privilege('${reader}', '${view}', 'SELECT WITH GRANT OPTION') AS delegates`

/** Tries to delegate as the reader with its read-only default lifted; GRANT warns rather than fails without authority. */
async function delegates(url: string, recipient: string, check: pg.Pool) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    await client.query("SET default_transaction_read_only = off")
    await client.query(`GRANT SELECT ON ${view} TO ${recipient}`).catch(() => undefined)
  } finally {
    await client.end()
  }
  return (
    await check.query(`SELECT has_table_privilege('${recipient}', '${view}', 'SELECT') AS ok`)
  ).rows[0].ok
}

describe("reader provisioner", () => {
  beforeAll(() =>
    createReportDatabase("provision_staging", {
      environment: "staging",
      role: "cloud-console-error-report-reader-provision-staging",
      password: "staging-reader",
    }),
  )

  it.each([
    [
      "table",
      "CREATE TABLE audit.secret (value text); GRANT SELECT ON audit.secret TO PUBLIC",
      /beyond the projection/,
    ],
    [
      "column",
      "CREATE TABLE audit.secret (value text); GRANT SELECT (value) ON audit.secret TO PUBLIC",
      /beyond the projection/,
    ],
    [
      "sequence",
      "CREATE SEQUENCE audit.secret; GRANT USAGE ON SEQUENCE audit.secret TO PUBLIC",
      /beyond the projection/,
    ],
    ["schema", "GRANT CREATE ON SCHEMA audit TO PUBLIC", /create schema objects/],
    [
      "function",
      "CREATE FUNCTION public.leak() RETURNS text LANGUAGE sql SECURITY DEFINER AS 'SELECT title FROM error_reports LIMIT 1'",
      /non-system routines/,
    ],
    [
      "procedure",
      "CREATE PROCEDURE audit.leak() LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'",
      /non-system routines/,
    ],
  ])("refuses inherited %s access and rolls back the reader", (kind, extraSql, error) => {
    const database = `audit_${kind}`
    const role = `cloud-console-error-report-reader-audit-${kind}`
    psql("postgres", "postgres", `CREATE DATABASE ${database}`)
    psql("postgres", database, migrationsSql())
    psql(
      "postgres",
      database,
      `CREATE SCHEMA audit; GRANT USAGE ON SCHEMA audit TO PUBLIC; ${extraSql}`,
    )
    expect(() =>
      psql(
        "postgres",
        database,
        provisionerSql({
          database,
          role,
          environment: "staging",
          password: "audit-reader",
        }),
      ),
    ).toThrow(error)
    expect(
      psql(
        "postgres",
        database,
        `COPY (SELECT rolname FROM pg_roles WHERE rolname = '${role}') TO STDOUT`,
      ),
    ).toBe("")
    expect(psql("postgres", database, "COPY cloud_console_policy TO STDOUT")).toBe("")
  })

  it("refuses a different classification with a new reader and preserves the existing reader", async () => {
    psql("postgres", "postgres", "CREATE DATABASE classification")
    psql("postgres", "classification", migrationsSql())
    psql(
      "postgres",
      "classification",
      "INSERT INTO error_reports (title, message, report_environment) VALUES ('staging row', 'x', 'staging'), ('production row', 'x', 'production')",
    )
    const existing = {
      database: "classification",
      environment: "staging",
      role: "cloud-console-error-report-reader-classification-a",
      password: "classification-reader",
    }
    psql("postgres", "classification", provisionerSql(existing))
    const reader = new pg.Client({
      connectionString: readerUrl(existing.role, existing.password, "classification"),
    })
    await reader.connect()
    try {
      const rows = [{ title: "staging row", report_environment: "staging" }]
      expect((await reader.query(`SELECT title, report_environment FROM ${view}`)).rows).toEqual(
        rows,
      )
      expect(() =>
        psql(
          "postgres",
          "classification",
          provisionerSql({
            ...existing,
            environment: "production",
            role: "cloud-console-error-report-reader-classification-b",
          }),
        ),
      ).toThrow(/Database is already classified as staging/)
      expect(psql("postgres", "classification", "COPY cloud_console_policy TO STDOUT")).toBe(
        "t\tstaging\n",
      )
      expect((await reader.query(`SELECT title, report_environment FROM ${view}`)).rows).toEqual(
        rows,
      )
      expect(
        psql(
          "postgres",
          "classification",
          "COPY (SELECT rolname FROM pg_roles WHERE rolname = 'cloud-console-error-report-reader-classification-b') TO STDOUT",
        ),
      ).toBe("")
    } finally {
      await reader.end()
    }
  })

  it("serializes conflicting first-time classifications", async () => {
    psql("postgres", "postgres", "CREATE DATABASE concurrent_classification")
    psql("postgres", "concurrent_classification", migrationsSql())
    const results = await Promise.allSettled(
      ["staging", "production"].map((environment) =>
        psqlAsync(
          "postgres",
          "concurrent_classification",
          provisionerSql({
            database: "concurrent_classification",
            environment,
            role: `cloud-console-error-report-reader-race-${environment}`,
            password: "race-reader",
          }),
        ),
      ),
    )
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    const rejected = results.find((result) => result.status === "rejected")
    expect(rejected?.status === "rejected" && rejected.reason.message).toMatch(
      /Database is already classified/,
    )
    const winner = results[0].status === "fulfilled" ? "staging" : "production"
    expect(
      psql("postgres", "concurrent_classification", "COPY cloud_console_policy TO STDOUT"),
    ).toBe(`t\t${winner}\n`)
    expect(
      psql(
        "postgres",
        "concurrent_classification",
        "COPY (SELECT rolname FROM pg_roles WHERE rolname LIKE 'cloud-console-error-report-reader-race-%') TO STDOUT",
      ),
    ).toBe(`cloud-console-error-report-reader-race-${winner}\n`)
  })

  it("accepts the longest database id the role name limit allows and refuses a longer one", () => {
    const reader = (idLength: number) => ({
      database: "provision_staging",
      environment: "staging",
      role: `cloud-console-error-report-reader-${"a".repeat(idLength)}`,
      password: "long-reader",
    })
    expect(reader(29).role).toHaveLength(63)
    const stderr = (() => {
      try {
        provisionerSql(reader(30))
      } catch (error) {
        return String((error as { stderr?: Buffer }).stderr)
      }
    })()
    expect(stderr).toContain("Invalid per-database reader role name")
    expect(() => psql("postgres", "provision_staging", provisionerSql(reader(29)))).not.toThrow()
  })

  it("replays the actual reader SQL and refuses role reuse for another database", () => {
    const reader = {
      database: "provision_staging",
      environment: "staging",
      role: "cloud-console-error-report-reader-provision",
      password: "fixture-password",
    }
    const sql = provisionerSql(reader)
    expect(() => psql("postgres", "provision_staging", sql)).not.toThrow()
    expect(() => psql("postgres", "provision_staging", sql)).not.toThrow()
    const foreign = provisionerSql({ ...reader, database: "provision_production" })
    expect(() => psql("postgres", "provision_staging", foreign)).toThrow(
      /not reserved for this database/,
    )
  })

  it("strips table and column grant options the owner can revoke, so the reader cannot delegate", async () => {
    const role = "cloud-console-error-report-reader-provision"
    const sql = provisionerSql({
      database: "provision_staging",
      environment: "staging",
      role,
      password: "fixture-password",
    })
    const staging = new pg.Pool({ connectionString: testDatabaseUrl("provision_staging") })
    const url = readerUrl(role, "fixture-password", "provision_staging")
    try {
      await staging.query("CREATE ROLE unrelated_reader")
      for (const grant of [
        `GRANT SELECT ON ${view} TO "${role}" WITH GRANT OPTION`,
        `GRANT SELECT (title) ON ${view} TO "${role}" WITH GRANT OPTION`,
      ]) {
        await staging.query(grant)
        expect((await staging.query(delegation(role))).rows[0].delegates).toBe(true)
        psql("postgres", "provision_staging", sql)
        expect((await staging.query(delegation(role))).rows[0].delegates).toBe(false)
        expect(await delegates(url, "unrelated_reader", staging)).toBe(false)
      }
      expect(
        (await staging.query(`SELECT has_table_privilege('${role}', '${view}', 'SELECT') AS ok`))
          .rows[0].ok,
      ).toBe(true)
    } finally {
      await staging.end()
    }
  })

  it("upgrades existing reports and provisions through a NOSUPERUSER CREATEROLE database owner", async () => {
    const root = new pg.Pool({ connectionString: testDatabaseUrl("postgres") })
    try {
      await root.query(
        "CREATE ROLE scoped_admin CREATEROLE CREATEDB LOGIN; CREATE ROLE scoped_ingest LOGIN",
      )
      psql("scoped_admin", "postgres", "CREATE DATABASE scoped")
      psql("postgres", "scoped", "GRANT ALL ON SCHEMA public TO scoped_ingest")
      psql("scoped_ingest", "scoped", migrationsSql("008_error_report_delivery.sql"))
      psql(
        "scoped_ingest",
        "scoped",
        "INSERT INTO error_reports (title, message, report_environment) VALUES ('scoped', 'x', 'staging')",
      )
      // Later migrations add columns; the upgrade must leave the values that already exist unchanged.
      const columns = psql(
        "scoped_ingest",
        "scoped",
        "COPY (SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'error_reports'::regclass AND attnum > 0 AND NOT attisdropped) TO STDOUT",
      ).trim()
      const reports = `COPY (SELECT row_to_json(r) FROM (SELECT ${columns} FROM error_reports ORDER BY id) r) TO STDOUT`
      const beforeUpgrade = psql("scoped_ingest", "scoped", reports)
      expect(
        psql(
          "scoped_ingest",
          "scoped",
          "COPY (SELECT to_regclass('cloud_console_error_reports') IS NULL) TO STDOUT",
        ),
      ).toBe("t\n")
      psql("scoped_ingest", "scoped", migrationsSql())
      expect(psql("scoped_ingest", "scoped", reports)).toBe(beforeUpgrade)
      const sql = provisionerSql({
        database: "scoped",
        environment: "staging",
        role: "cloud-console-error-report-reader-scoped",
        password: "scoped-reader",
      })
      expect(() => psql("scoped_admin", "scoped", sql)).toThrow(
        /cannot set reader logging defaults/,
      )
      await root.query(`GRANT SET ON PARAMETER ${superuserOnly.join(", ")} TO scoped_admin`)
      expect(() => psql("scoped_admin", "scoped", sql)).not.toThrow()
      expect(() => psql("scoped_admin", "scoped", sql)).not.toThrow()
      // The administrator resets the database-specific logging override, but not a parameter it may not set.
      for (const setting of ["log_statement = 'all'", "log_lock_waits = on"])
        await root.query(
          `ALTER ROLE "cloud-console-error-report-reader-scoped" IN DATABASE scoped SET ${setting}`,
        )
      expect(() => psql("scoped_admin", "scoped", sql)).toThrow(
        /settings the administrator cannot reset: log_lock_waits;/,
      )
      await root.query(
        `ALTER ROLE "cloud-console-error-report-reader-scoped" IN DATABASE scoped RESET log_lock_waits`,
      )
      expect(() => psql("scoped_admin", "scoped", sql)).not.toThrow()
      expect(
        (
          await root.query(
            `SELECT count(*)::int AS n FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
             JOIN pg_database d ON d.oid = s.setdatabase
             WHERE r.rolname = 'cloud-console-error-report-reader-scoped' AND d.datname = 'scoped'`,
          )
        ).rows[0].n,
      ).toBe(0)
      expect(
        (
          await root.query(
            "SELECT rolsuper, rolcreaterole, rolcreatedb, rolinherit FROM pg_roles WHERE rolname = 'cloud-console-error-report-reader-scoped'",
          )
        ).rows[0],
      ).toEqual({ rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolinherit: false })
      // Grant options from the view owner are outside the administrator's authority: fail closed.
      const scoped = new pg.Pool({ connectionString: testDatabaseUrl("scoped") })
      try {
        const reader = "cloud-console-error-report-reader-scoped"
        for (const columns of ["", " (title)"]) {
          psql(
            "scoped_ingest",
            "scoped",
            `GRANT SELECT${columns} ON ${view} TO "${reader}" WITH GRANT OPTION`,
          )
          expect(() => psql("scoped_admin", "scoped", sql)).toThrow(/can delegate the projection/)
          expect((await scoped.query(delegation(reader))).rows[0].delegates).toBe(true)
          psql(
            "scoped_ingest",
            "scoped",
            `REVOKE GRANT OPTION FOR SELECT ON ${view} FROM "${reader}"`,
          )
        }
        // The administrator's own grant option is within its authority: removed.
        psql("scoped_admin", "scoped", `GRANT SELECT ON ${view} TO "${reader}" WITH GRANT OPTION`)
        expect((await scoped.query(delegation(reader))).rows[0].delegates).toBe(true)
        expect(() => psql("scoped_admin", "scoped", sql)).not.toThrow()
        expect((await scoped.query(delegation(reader))).rows[0].delegates).toBe(false)
      } finally {
        await scoped.end()
      }
    } finally {
      await root.end()
    }
    const reader = new pg.Client({
      connectionString: readerUrl(
        "cloud-console-error-report-reader-scoped",
        "scoped-reader",
        "scoped",
      ),
    })
    await reader.connect()
    try {
      expect((await reader.query("SELECT title FROM cloud_console_error_reports")).rows).toEqual([
        { title: "scoped" },
      ])
      expect(
        (
          await reader.query(
            "SELECT has_database_privilege(current_user, current_database(), 'TEMP') AS temp",
          )
        ).rows[0].temp,
      ).toBe(false)
      await reader.query("SET default_transaction_read_only = off")
      for (const sql of [
        "CREATE TEMP TABLE injected (id int)",
        "INSERT INTO error_reports (title, message) VALUES ('x', 'x')",
        "SELECT * FROM cloud_console_policy",
        "SELECT * FROM error_reports",
      ])
        await expect(reader.query(sql)).rejects.toMatchObject({ code: "42501" })
    } finally {
      await reader.end()
    }
  })
})

describe("provisioner exit status", () => {
  const input = {
    database: "exit_status",
    environment: "staging",
    role: "cloud-console-error-report-reader-exit-status",
    password: "exit-status-reader",
  }
  const login = async (password: string) => {
    const client = new pg.Client({
      connectionString: readerUrl(input.role, password, input.database),
    })
    try {
      await client.connect()
      return (await client.query("SELECT current_user AS user")).rows[0].user
    } catch (error) {
      return (error as { code?: string }).code
    } finally {
      await client.end().catch(() => undefined)
    }
  }
  // A psql that must not run: every refusal below happens before the script starts psql.
  let noPsql: string
  let withoutPsql: string

  beforeAll(() => {
    noPsql = mkdtempSync(join(tmpdir(), "zkmoney-api-no-psql-"))
    writeFileSync(join(noPsql, "psql"), "#!/bin/sh\necho psql-started >&2\nexit 99\n", {
      mode: 0o755,
    })
    withoutPsql = `${noPsql}:${process.env.PATH}`
    return createReportDatabase(input.database)
  })
  afterAll(() => rmSync(noPsql, { recursive: true, force: true }))

  it.each([
    [
      "no verified environment",
      { VERIFIED_REPORT_ENVIRONMENT: undefined },
      /VERIFIED_REPORT_ENVIRONMENT/,
    ],
    [
      "an unknown environment",
      { VERIFIED_REPORT_ENVIRONMENT: "qa" },
      /must be staging or production/,
    ],
    ["no CA bundle", { PGSSLROOTCERT: undefined }, /PGSSLROOTCERT/],
    [
      "no reader password",
      { CLOUD_CONSOLE_READER_PASSWORD: undefined },
      /reader password is required/,
    ],
    [
      "an invalid role name",
      { CLOUD_CONSOLE_READER_ROLE: "cloud-console-error-report-reader-Upper" },
      /Invalid per-database reader role name/,
    ],
    ["an invalid database name", { PGDATABASE: "exit status" }, /Invalid database identity/],
  ])("exits 3 before starting psql for %s", async (_label, override, message) => {
    const run = await runProvisioner({ ...provisionerEnv(input), ...override, PATH: withoutPsql })
    expect(run.status).toBe(3)
    expect(run.stderr).toMatch(message)
    expect(run.stderr).not.toContain("psql-started")
  })

  it("exits 3 before starting psql for a password that is not valid UTF-8", () => {
    const run = spawnSync(
      "bash",
      ["-c", 'CLOUD_CONSOLE_READER_PASSWORD="$(printf "\\377")" exec bash "$SCRIPT"'],
      {
        env: {
          ...process.env,
          ...provisionerEnv(input),
          PATH: withoutPsql,
          SCRIPT: scriptPath.pathname,
        },
      },
    )
    expect(run.status).toBe(3)
    expect(run.stderr.toString()).toContain("The reader password must be valid UTF-8")
    expect(run.stderr.toString()).not.toContain("psql-started")
  })

  it("exits 0 on commit and 4 whenever psql fails, including a rejected statement", async () => {
    expect((await runProvisioner(provisionerEnv(input))).status).toBe(0)
    expect(await login(input.password)).toBe(input.role)

    const refused = await runProvisioner(
      provisionerEnv({ ...input, environment: "production", password: "refused-reader" }),
    )
    expect(refused.status).toBe(4)
    expect(refused.stderr).toContain("Database is already classified as staging")
    expect(await login("refused-reader")).toBe("28P01")
  })

  // psql exits 3 on SIGINT even after COMMIT, so neither interruption may look like a refusal.
  it.each([
    [
      "the backend is terminated",
      (pid: number, observer: pg.Client) =>
        observer.query("SELECT pg_terminate_backend($1)", [pid]).then(() => undefined),
      "terminating connection due to administrator command",
    ],
    [
      "psql alone receives SIGINT",
      () => {
        execFileSync("docker", [
          "exec",
          process.env.ZKMONEY_API_TEST_DB_CONTAINER!,
          "sh",
          "-c",
          'kill -INT $(pgrep -f "psql --no-psqlrc --set [O]N_ERROR_STOP=1")',
        ])
      },
      "canceling statement due to user request",
    ],
  ])(
    "exits 4 with nothing committed when %s mid-transaction",
    async (_label, interrupt, message) => {
      // An uncommitted update of schema public's catalog row holds the provisioner after it changed the password.
      const url = testDatabaseUrl(input.database)
      const holder = new pg.Client({ connectionString: url })
      const observer = new pg.Client({ connectionString: url })
      await Promise.all([holder.connect(), observer.connect()])
      try {
        await holder.query("BEGIN")
        await holder.query("CREATE ROLE exit_status_holder")
        await holder.query("GRANT USAGE ON SCHEMA public TO exit_status_holder")
        const lost = runProvisioner(provisionerEnv({ ...input, password: "lost-reader" }))
        let pid: number | undefined
        for (let i = 0; i < 300 && pid === undefined; i++) {
          pid = (
            await observer.query(
              `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'
               AND query LIKE 'REVOKE CREATE ON SCHEMA public%'`,
              [input.database],
            )
          ).rows[0]?.pid
          if (pid === undefined) await new Promise((resolve) => setTimeout(resolve, 50))
        }
        expect(pid).toBeDefined()
        await interrupt(pid!, observer)
        const run = await lost
        expect(run.status).toBe(4)
        expect(run.stderr).toContain(message)
      } finally {
        await holder.query("ROLLBACK").catch(() => undefined)
        await Promise.all([holder.end(), observer.end()])
      }
      expect(await login("lost-reader")).toBe("28P01")
      expect(await login(input.password)).toBe(input.role)
    },
    60_000,
  )
})
