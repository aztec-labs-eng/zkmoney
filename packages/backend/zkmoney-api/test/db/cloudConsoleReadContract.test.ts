import { existsSync, readFileSync, readdirSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  CLOUD_CONSOLE_READ_CONTRACT_VERSION,
  ERROR_REPORT_RETENTION_DAYS,
} from "../../src/errorReportPolicy.js"

const repoRoot = new URL("../../../../../", import.meta.url)
const contract = JSON.parse(
  readFileSync(
    new URL("../../src/db/cloud-console-read-contract.v1.json", import.meta.url),
    "utf8",
  ),
)
const migrationsDir = new URL(`${contract.migrations.directory}/`, repoRoot)
const migration = (file: string) => readFileSync(new URL(file, migrationsDir), "utf8")

/** Statements left after dropping `--` comments. */
const statements = (sql: string) =>
  sql
    .replace(/--.*$/gm, "")
    .split(";")
    .filter((statement) => statement.trim())

describe("cloud-console read contract v1", () => {
  it("states the same version and retention window as the policy constants and the view", () => {
    expect(contract.version).toBe(CLOUD_CONSOLE_READ_CONTRACT_VERSION)
    expect(contract.policy.retentionDays).toBe(ERROR_REPORT_RETENTION_DAYS)
    const readModel = migration("011_cloud_console_read_model.sql")
    expect(readModel.match(/INTERVAL '\d+ days'/g)).toEqual([
      `INTERVAL '${ERROR_REPORT_RETENTION_DAYS} days'`,
    ])
    expect(readModel).toContain(`${contract.policy.clock}() - INTERVAL`)
  })

  it("requires migrations that exist, in runner order, with the concurrent index alone", () => {
    const files = readdirSync(migrationsDir).filter((file) => file.endsWith(".sql"))
    const required: string[] = contract.migrations.requires
    expect(required.filter((file) => !files.includes(file))).toEqual([])
    expect([...required].sort()).toEqual(required)
    const index = migration("011a_cloud_console_index.sql")
    expect(statements(index)).toHaveLength(1)
    expect(index).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${contract.index.name}`)
    const { name, table, columns } = contract.index
    expect(migration("011b_cloud_console_index_check.sql")).toContain(
      `pg_get_indexdef(indexrelid) = 'CREATE INDEX ${name} ON public.${table} USING btree (${columns.join(
        ", ",
      )})'`,
    )
  })

  it("names the provisioner that enforces its reader role pattern, and its documentation", () => {
    const provisioner = new URL(contract.reader.provisioner, repoRoot)
    const script = readFileSync(provisioner, "utf8")
    expect(script).toContain(`r'${contract.reader.rolePattern}'`)
    expect(script).toContain(`len(role) > ${contract.reader.roleMaxLength}`)
    expect(existsSync(new URL(contract.documentation, repoRoot))).toBe(true)
  })
})
