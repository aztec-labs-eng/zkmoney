/**
 * Compares the actual projection, policy and provisioned readers with the v1 read contract, in one
 * database per classified environment.
 */
import { readFileSync } from "node:fs"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createReportDatabase, psql, readerUrl, testDatabaseUrl } from "../support/provisioner.js"

interface ReadContract {
  view: {
    name: string
    columns: { name: string; type: string; nullable: boolean }[]
  }
  policy: { table: string; environments: string[]; retentionDays: number }
  index: { name: string; table: string; columns: string[] }
  reader: {
    rolePattern: string
    roleMaxLength: number
    attributes: Record<string, boolean>
    privileges: {
      database: string[]
      schemas: Record<string, string[]>
      relations: Record<string, string[]>
    }
    settings: Record<string, string>
    revokedFromPublic: { database: string[]; schemas: Record<string, string[]> }
  }
}

const contract: ReadContract = JSON.parse(
  readFileSync(
    new URL("../../src/db/cloud-console-read-contract.v1.json", import.meta.url),
    "utf8",
  ),
)
const view = contract.view.name
const database = (environment: string) => `contract_${environment}`
const reader = (environment: string) => ({
  environment,
  role: `cloud-console-error-report-reader-contract-${environment}`,
  password: `contract-${environment}-reader`,
})

const admins = new Map<string, pg.Pool>()
const admin = (environment: string) => admins.get(environment)!

async function asReader<T>(
  environment: string,
  run: (client: pg.Client) => Promise<T>,
  target = database(environment),
): Promise<T> {
  const { role, password } = reader(environment)
  const client = new pg.Client({ connectionString: readerUrl(role, password, target) })
  await client.connect()
  try {
    return await run(client)
  } finally {
    await client.end()
  }
}

beforeAll(async () => {
  for (const environment of contract.policy.environments) {
    await createReportDatabase(database(environment), reader(environment))
    admins.set(
      environment,
      new pg.Pool({ connectionString: testDatabaseUrl(database(environment)) }),
    )
  }
})
afterAll(async () => {
  await Promise.all([...admins.values()].map((pool) => pool.end()))
})

describe("projection shape", () => {
  it("exposes exactly the contract's ordered columns and types behind a security barrier", async () => {
    const pool = admin("staging")
    const columns = await pool.query(
      `SELECT attname AS name, format_type(atttypid, atttypmod) AS type FROM pg_attribute
       WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`,
      [`public.${view}`],
    )
    expect(columns.rows).toEqual(contract.view.columns.map(({ name, type }) => ({ name, type })))
    const relation = await pool.query(
      "SELECT relkind, reloptions FROM pg_class WHERE oid = $1::regclass",
      [`public.${view}`],
    )
    expect(relation.rows).toEqual([{ relkind: "v", reloptions: ["security_barrier=true"] }])
  })

  it("keeps storage-only report columns such as env out of the reader's reach", async () => {
    const pool = admin("staging")
    const stored = await pool.query(
      `SELECT attname FROM pg_attribute
       WHERE attrelid = 'public.error_reports'::regclass AND attnum > 0 AND NOT attisdropped`,
    )
    const projected = new Set(contract.view.columns.map(({ name }) => name))
    const storageOnly = stored.rows.map(({ attname }) => attname).filter((c) => !projected.has(c))
    expect(storageOnly).toEqual(expect.arrayContaining(["env", "posthog_payload"]))
    const { role } = reader("staging")
    for (const column of storageOnly) {
      const privilege = await pool.query(
        "SELECT has_column_privilege($1, 'public.error_reports', $2, 'SELECT') AS held",
        [role, column],
      )
      expect([column, privilege.rows[0].held]).toEqual([column, false])
    }
    await asReader("staging", async (client) => {
      for (const column of storageOnly) {
        const error = await client.query(`SELECT ${column} FROM ${view}`).then(
          () => undefined,
          (e: { code?: string }) => e.code,
        )
        expect([column, error]).toEqual([column, "42703"])
      }
    })
  })

  it("matches each column's nullability to the base table, except the policy join column", async () => {
    const base = await admin("staging").query(
      `SELECT attname, attnotnull FROM pg_attribute
       WHERE attrelid = 'public.error_reports'::regclass AND attnum > 0 AND NOT attisdropped`,
    )
    const notNull = new Map(base.rows.map((row) => [row.attname, row.attnotnull]))
    for (const column of contract.view.columns) {
      // The equality join with the policy row drops NULL environments; the visibility test proves it.
      const baseNotNull = column.name === "report_environment" ? false : !column.nullable
      expect([column.name, notNull.get(column.name)]).toEqual([column.name, baseNotNull])
    }
  })

  it("keeps the policy a single row limited to the contract's environments", async () => {
    const client = await admin("staging").connect()
    try {
      for (const environment of contract.policy.environments) {
        await client.query("BEGIN")
        await client.query(`UPDATE ${contract.policy.table} SET report_environment = $1`, [
          environment,
        ])
        await client.query("ROLLBACK")
      }
      await expect(
        client.query(`UPDATE ${contract.policy.table} SET report_environment = 'dev'`),
      ).rejects.toMatchObject({ code: "23514" })
      await expect(
        client.query(`INSERT INTO ${contract.policy.table} VALUES (false, 'staging')`),
      ).rejects.toMatchObject({ code: "23514" })
      await expect(
        client.query(`INSERT INTO ${contract.policy.table} VALUES (true, 'production')`),
      ).rejects.toMatchObject({ code: "23505" })
      expect((await client.query(`SELECT * FROM ${contract.policy.table}`)).rows).toEqual([
        { singleton: true, report_environment: "staging" },
      ])
    } finally {
      client.release()
    }
  })

  it("builds the contract's valid index", async () => {
    const { name, table, columns } = contract.index
    const index = await admin("staging").query(
      `SELECT indexdef, indisvalid, indisready FROM pg_indexes
       JOIN pg_index ON indexrelid = format('%I.%I', schemaname, indexname)::regclass
       WHERE schemaname = 'public' AND indexname = $1`,
      [name],
    )
    expect(index.rows).toEqual([
      {
        indexdef: `CREATE INDEX ${name} ON public.${table} USING btree (${columns.join(", ")})`,
        indisvalid: true,
        indisready: true,
      },
    ])
  })
})

describe("visibility policy", () => {
  it.each(contract.policy.environments)(
    "shows the %s reader only classified, unexpired rows in lists, aggregates and direct reads",
    async (environment) => {
      const other = contract.policy.environments.find((e) => e !== environment)!
      const days = contract.policy.retentionDays
      const pool = admin(environment)
      await pool.query("TRUNCATE error_reports")
      const inserted = await pool.query(
        `INSERT INTO error_reports (title, message, report_environment, created_at) VALUES
           ('recent', 'x', $1, now() - interval '1 hour'),
           ('inside window', 'x', $1, now() - make_interval(days => $3::int) + interval '1 hour'),
           ('other environment', 'x', $2, now() - interval '1 hour'),
           ('unclassified', 'x', NULL, now() - interval '1 hour'),
           ('expired', 'x', $1, now() - make_interval(days => $3::int) - interval '1 hour')
         RETURNING id, title`,
        [environment, other, days],
      )
      const ids = Object.fromEntries(inserted.rows.map((row) => [row.title, row.id]))
      await asReader(environment, async (client) => {
        const list = await client.query(
          `SELECT title FROM ${view} ORDER BY created_at DESC, id DESC`,
        )
        expect(list.rows).toEqual([{ title: "recent" }, { title: "inside window" }])
        const summary = await client.query(
          `SELECT report_environment, count(*)::int AS submissions FROM ${view} GROUP BY 1`,
        )
        expect(summary.rows).toEqual([{ report_environment: environment, submissions: 2 }])
        for (const [title, id] of Object.entries(ids)) {
          const detail = await client.query(`SELECT title FROM ${view} WHERE id = $1`, [id])
          expect([title, detail.rowCount]).toEqual([
            title,
            ["recent", "inside window"].includes(title) ? 1 : 0,
          ])
        }
      })
    },
  )

  it("denies a reader the projection of another environment's database", async () => {
    await asReader(
      "staging",
      async (client) => {
        await expect(client.query(`SELECT 1 FROM ${view}`)).rejects.toMatchObject({
          code: "42501",
        })
      },
      database("production"),
    )
  })

  it("exposes no rows while the policy row is missing", async () => {
    await createReportDatabase("contract_unclassified")
    const pool = new pg.Pool({ connectionString: testDatabaseUrl("contract_unclassified") })
    try {
      await pool.query(
        "INSERT INTO error_reports (title, message, report_environment) VALUES ('x', 'x', 'staging')",
      )
      expect((await pool.query(`SELECT count(*)::int AS n FROM ${view}`)).rows).toEqual([{ n: 0 }])
    } finally {
      await pool.end()
    }
  })

  it("returns bigint IDs as decimal strings and keeps timestamp microseconds", async () => {
    const pool = admin("staging")
    await pool.query("TRUNCATE error_reports")
    await pool.query("ALTER TABLE error_reports ALTER COLUMN id RESTART WITH 9007199254740993")
    await pool.query(
      `INSERT INTO error_reports (title, message, report_environment, created_at)
       VALUES ('precise', 'x', 'staging',
               date_trunc('second', now()) - interval '1 hour' + interval '0.123456 seconds')`,
    )
    await asReader("staging", async (client) => {
      const { rows } = await client.query(
        `SELECT id, (extract(microseconds FROM created_at)::bigint % 1000000)::int AS micros
         FROM ${view}`,
      )
      expect(rows).toEqual([{ id: "9007199254740993", micros: 123456 }])
    })
  })
})

describe("provisioned reader", () => {
  const tablePrivileges = [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
  ]
  const columnPrivileges = ["SELECT", "INSERT", "UPDATE", "REFERENCES"]
  const sequencePrivileges = ["USAGE", "SELECT", "UPDATE"]

  it.each(contract.policy.environments)(
    "holds exactly the contract's role attributes, settings and privileges in %s",
    async (environment) => {
      const { role } = reader(environment)
      const { privileges } = contract.reader
      const pool = admin(environment)
      expect(role).toMatch(new RegExp(`^${contract.reader.rolePattern}$`))
      expect(role.length).toBeLessThanOrEqual(contract.reader.roleMaxLength)

      const attributes = Object.keys(contract.reader.attributes)
      const roleRow = await pool.query(
        `SELECT ${attributes.join(", ")} FROM pg_roles WHERE rolname = $1`,
        [role],
      )
      expect(roleRow.rows).toEqual([contract.reader.attributes])
      const memberships = await pool.query(
        `SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid IN (m.member, m.roleid)
         WHERE r.rolname = $1`,
        [role],
      )
      expect(memberships.rowCount).toBe(0)
      const settings = await pool.query(
        `SELECT unnest(setconfig) AS setting FROM pg_db_role_setting s
         JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = $1 AND s.setdatabase = 0`,
        [role],
      )
      expect(
        Object.fromEntries(settings.rows.map(({ setting }) => setting.split(/=(.*)/s).slice(0, 2))),
      ).toEqual(contract.reader.settings)

      for (const privilege of ["CONNECT", "CREATE", "TEMPORARY"]) {
        const held = await pool.query(
          "SELECT has_database_privilege($1, current_database(), $2) AS held",
          [role, privilege],
        )
        expect([privilege, held.rows[0].held]).toEqual([
          privilege,
          privileges.database.includes(privilege),
        ])
      }

      const schemas = await pool.query(
        `SELECT nspname, has_schema_privilege($1, oid, 'USAGE') AS usage,
                has_schema_privilege($1, oid, 'CREATE') AS create
         FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'`,
        [role],
      )
      for (const { nspname, usage, create } of schemas.rows) {
        const expected = privileges.schemas[nspname] ?? []
        expect([nspname, usage, create]).toEqual([
          nspname,
          expected.includes("USAGE"),
          expected.includes("CREATE"),
        ])
      }

      const relations = await pool.query(
        `SELECT c.oid, c.relname, c.relkind FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
           AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')`,
      )
      expect(relations.rows.map(({ relname }) => relname)).toContain(view)
      for (const { oid, relname, relkind } of relations.rows) {
        const expected = privileges.relations[relname] ?? []
        const kinds = relkind === "S" ? sequencePrivileges : tablePrivileges
        const held = []
        for (const privilege of kinds) {
          const check = relkind === "S" ? "has_sequence_privilege" : "has_table_privilege"
          const result = await pool.query(`SELECT ${check}($1, $2::oid, $3) AS held`, [
            role,
            oid,
            privilege,
          ])
          if (result.rows[0].held) held.push(privilege)
        }
        if (relkind !== "S") {
          for (const privilege of columnPrivileges) {
            const result = await pool.query(
              "SELECT has_any_column_privilege($1, $2::oid, $3) AS held",
              [role, oid, privilege],
            )
            if (result.rows[0].held && !held.includes(privilege)) held.push(`column ${privilege}`)
          }
        }
        expect([relname, held]).toEqual([relname, expected])
      }

      const delegation = await pool.query(
        `SELECT has_table_privilege($1, $2, 'SELECT WITH GRANT OPTION')
             OR has_any_column_privilege($1, $2, 'SELECT WITH GRANT OPTION') AS delegates`,
        [role, `public.${view}`],
      )
      expect(delegation.rows[0].delegates).toBe(false)

      const routines = await pool.query(
        `SELECT p.oid::regprocedure::text AS routine FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
           AND has_function_privilege($1, p.oid, 'EXECUTE')`,
        [role],
      )
      expect(routines.rows).toEqual([])
    },
  )

  it("revokes the contract's PUBLIC privileges database-wide", async () => {
    const pool = admin("staging")
    await pool.query("CREATE ROLE contract_ordinary_login LOGIN")
    const { database: databasePrivileges, schemas } = contract.reader.revokedFromPublic
    for (const privilege of databasePrivileges) {
      const held = await pool.query(
        "SELECT has_database_privilege('contract_ordinary_login', current_database(), $1) AS held",
        [privilege],
      )
      expect([privilege, held.rows[0].held]).toEqual([privilege, false])
    }
    for (const [schema, revoked] of Object.entries(schemas)) {
      for (const privilege of revoked) {
        const held = await pool.query(
          "SELECT has_schema_privilege('contract_ordinary_login', $1, $2) AS held",
          [schema, privilege],
        )
        expect([schema, privilege, held.rows[0].held]).toEqual([schema, privilege, false])
      }
    }
  })

  it("starts read-only and is denied writes, new objects and every other relation", async () => {
    const others = await admin("staging").query(
      `SELECT format('%I.%I', n.nspname, c.relname) AS name, c.relkind FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
         AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND c.relname <> $1`,
      [view],
    )
    expect(others.rows.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "public.error_reports",
        "public.cloud_console_policy",
        "public.events",
        "public.paylink_events",
      ]),
    )
    await asReader("staging", async (client) => {
      const settings = await client.query(
        "SELECT current_setting('default_transaction_read_only') AS ro, current_setting('statement_timeout') AS timeout",
      )
      expect(settings.rows).toEqual([
        {
          ro: contract.reader.settings.default_transaction_read_only,
          timeout: contract.reader.settings.statement_timeout,
        },
      ])
      const write = "INSERT INTO error_reports (title, message) VALUES ('x', 'x')"
      await expect(client.query(write)).rejects.toMatchObject({ code: "25006" })
      await client.query("SET default_transaction_read_only = off")
      const denied = [
        write,
        "CREATE TABLE public.reader_owned (id int)",
        "CREATE TEMP TABLE reader_temp (id int)",
        ...others.rows.map(({ name, relkind }) =>
          relkind === "S" ? `SELECT nextval('${name}')` : `SELECT * FROM ${name} LIMIT 1`,
        ),
      ]
      for (const sql of denied) {
        const error = await client.query(sql).then(
          () => undefined,
          (e: { code?: string }) => e.code,
        )
        expect([sql, error]).toEqual([sql, "42501"])
      }
    })
  })
})
