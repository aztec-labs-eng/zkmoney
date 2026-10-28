import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Pool } from "pg"
import { loadSecretsIntoEnv } from "@obsidion/service-runtime/secrets"
import {
  CLOUD_CONSOLE_READ_CONTRACT_VERSION,
  ERROR_REPORT_RETENTION_DAYS,
} from "../../src/errorReportPolicy.js"
import { createPool } from "../../src/db/pool.js"
import {
  MaintenanceUsageError,
  PURGE_AFTER_DAYS,
  classifyErrorReports,
  previewReportClassification,
  purgeErrorReports,
  validateClassificationEvidence,
  validateClassificationScope,
} from "../../src/maintenance/errorReports.js"
import {
  maintenanceFailureMessage,
  parseMaintenanceArgs,
  runMaintenance,
} from "../../src/maintenance/errorReportsCli.js"

vi.mock("@obsidion/service-runtime/secrets", () => ({ loadSecretsIntoEnv: vi.fn() }))
vi.mock("../../src/db/pool.js", () => ({ createPool: vi.fn() }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

type QueryResult = { rows: unknown[]; rowCount?: number }

function fakePool(rowCount = 0) {
  const client = {
    query: vi.fn(
      async (sql: string, _values?: unknown[]): Promise<QueryResult> =>
        sql.includes("pg_try_advisory_lock")
          ? { rows: [{ locked: true }] }
          : { rows: [], rowCount },
    ),
    release: vi.fn(),
  }
  const connect = vi.fn(async () => client)
  return { pool: { connect } as unknown as Pool, connect, client }
}

const scope = {
  environment: "staging" as const,
  from: "2026-01-01T00:00:00.000Z",
  to: "2026-02-01T00:00:00.000Z",
  maxId: "9007199254740993",
}
const evidence = {
  ...scope,
  verifiedBy: "database operator",
  evidenceReferences: ["change-record-123"],
  workersStoppedAt: "2026-01-01T00:00:00.000Z",
}

describe("provider retention policy", () => {
  const contract = JSON.parse(
    readFileSync(new URL("../../src/db/cloud-console-read-contract.v1.json", import.meta.url), "utf8"),
  )

  it("purges only rows the read contract has already stopped showing", () => {
    expect(PURGE_AFTER_DAYS).toBe(ERROR_REPORT_RETENTION_DAYS)
    expect(PURGE_AFTER_DAYS).toBeGreaterThanOrEqual(contract.policy.retentionDays)
  })

  it("targets the policy table of the contract version it was written for", () => {
    expect(contract.version).toBe(1)
    expect(CLOUD_CONSOLE_READ_CONTRACT_VERSION).toBe(1)
    expect(contract.policy.table).toBe("cloud_console_policy")
    expect(contract.policy.environments).toEqual(["staging", "production"])
  })
})

describe("bounded report maintenance", () => {
  it("caps batches and always releases its advisory lock", async () => {
    const { pool, client } = fakePool(2)
    const log = vi.fn()
    expect(await purgeErrorReports(pool, { batchSize: 2, maxBatches: 3, log })).toMatchObject({
      rows: 6,
      batches: 3,
      outcome: "complete",
      exhausted: true,
    })
    const deletes = client.query.mock.calls.filter(([sql]) => sql.startsWith("WITH expired"))
    expect(deletes).toHaveLength(3)
    expect(deletes[0][1]).toEqual([PURGE_AFTER_DAYS, 2])
    expect(client.query.mock.calls.at(-1)?.[0]).toContain("pg_advisory_unlock")
    expect(client.release).toHaveBeenCalledWith(false)
  })

  it("defaults to ten batches of 500 rows", async () => {
    const { pool, client } = fakePool(500)
    expect(await purgeErrorReports(pool, { log: vi.fn() })).toMatchObject({
      rows: 5000,
      batches: 10,
      exhausted: true,
    })
    expect(client.query.mock.calls.find(([sql]) => sql.startsWith("WITH expired"))?.[1]).toEqual([
      PURGE_AFTER_DAYS,
      500,
    ])
  })

  it.each([
    { batchSize: 0 },
    { batchSize: 1001 },
    { batchSize: 1.5 },
    { maxBatches: 0 },
    { maxBatches: 21 },
  ])("rejects batch budget %o before connecting", async (budget) => {
    const { pool } = fakePool()
    await expect(purgeErrorReports(pool, { ...budget, log: vi.fn() })).rejects.toBeInstanceOf(
      MaintenanceUsageError,
    )
    await expect(
      classifyErrorReports(pool, scope, evidence, { ...budget, log: vi.fn() }),
    ).rejects.toBeInstanceOf(MaintenanceUsageError)
    expect(pool.connect).not.toHaveBeenCalled()
  })

  it("reports a drained run without exhaustion", async () => {
    const { pool } = fakePool()
    expect(await purgeErrorReports(pool, { log: vi.fn() })).toMatchObject({
      outcome: "complete",
      exhausted: false,
      rows: 0,
      batches: 1,
    })
  })

  it("stops starting batches after the 30-second budget", async () => {
    vi.useFakeTimers()
    const { pool, client } = fakePool()
    client.query.mockImplementation(async (sql: string) => {
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] }
      if (sql.startsWith("WITH expired")) vi.setSystemTime(Date.now() + 30_000)
      return { rows: [], rowCount: 2 }
    })
    expect(await purgeErrorReports(pool, { log: vi.fn() })).toMatchObject({
      outcome: "complete",
      exhausted: true,
      rows: 2,
      batches: 1,
    })
  })

  it.each(["57014", "42501", "secret report text", "abcde", "57014\n", 57014, undefined])(
    "reports only fixed failure diagnostics for database code %s",
    async (code) => {
      const { pool, client } = fakePool()
      client.query.mockRejectedValueOnce(
        Object.assign(new Error("secret report text"), { code, detail: "private row data" }),
      )
      const log = vi.fn()
      const error = await purgeErrorReports(pool, { log }).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(Error)
      expect(error).toHaveProperty("message", "maintenance_failed")
      expect(error).not.toHaveProperty("cause")
      expect(log).toHaveBeenCalledWith(expect.objectContaining({ code: "maintenance_failed" }))
      if (code === "57014" || code === "42501") {
        expect(error).toHaveProperty("pgCode", code)
        expect(log.mock.calls[0][0]).toHaveProperty("pgCode", code)
      } else {
        expect(error).not.toHaveProperty("pgCode")
        expect(log.mock.calls[0][0]).not.toHaveProperty("pgCode")
      }
      expect(JSON.stringify([error, log.mock.calls])).not.toMatch(/secret|private/)
      expect(maintenanceFailureMessage(error)).toBe(
        code === "57014" || code === "42501"
          ? `error_report_maintenance_failed pgCode=${code}`
          : "error_report_maintenance_failed",
      )
      expect(client.release).toHaveBeenCalledWith(true)
    },
  )

  it("skips a lock held by another session", async () => {
    const { pool, client } = fakePool()
    client.query.mockResolvedValueOnce({ rows: [{ locked: false }] })
    expect(await purgeErrorReports(pool, { log: vi.fn() })).toMatchObject({
      outcome: "busy",
      exhausted: false,
      rows: 0,
    })
    expect(client.query).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(false)
  })

  it("stops classification when the database policy differs from the scope", async () => {
    const { pool, client } = fakePool(1)
    client.query.mockImplementation(async (sql: string) =>
      sql.includes("pg_try_advisory_lock")
        ? { rows: [{ locked: true }] }
        : sql.includes("cloud_console_policy")
        ? { rows: [{ report_environment: "production" }] }
        : { rows: [], rowCount: 1 },
    )
    const log = vi.fn()
    await expect(classifyErrorReports(pool, scope, evidence, { log })).rejects.toThrow(
      "Database environment differs from verified scope",
    )
    expect(client.query.mock.calls.some(([sql]) => sql.startsWith("WITH candidates"))).toBe(false)
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed" }))
    // The failed connection is destroyed, which drops its session lock; unlocking it is skipped.
    expect(client.query.mock.calls.some(([sql]) => sql.includes("pg_advisory_unlock"))).toBe(false)
    expect(client.release).toHaveBeenCalledWith(true)
  })
})

describe("classification scope and evidence", () => {
  it("requires evidence for the exact classification scope", () => {
    expect(() => validateClassificationEvidence(scope, evidence)).not.toThrow()
    for (const change of [
      { environment: "production" },
      { from: "2025-12-31T00:00:00.000Z" },
      { to: "2026-03-01T00:00:00.000Z" },
      { maxId: "1" },
      { maxId: 9007199254740993 },
      { evidenceReferences: [] },
      { evidenceReferences: [" "] },
      { verifiedBy: "" },
      { verifiedBy: "  " },
      { workersStoppedAt: "2099-01-01T00:00:00Z" },
      { workersStoppedAt: "not a time" },
    ]) {
      expect(() =>
        validateClassificationEvidence(scope, { ...evidence, ...change } as never),
      ).toThrow(MaintenanceUsageError)
    }
  })

  it.each([
    { maxId: "0" },
    { maxId: "01" },
    { maxId: "-1" },
    { maxId: "9223372036854775808" },
    { environment: "dev" },
    { from: "2026-01-01T00:00:00Z" },
    { from: "2026-01-01T00:00:00.000+00:00" },
    { to: "2026-02-30T00:00:00.000Z" },
    { from: "2026-02-01T00:00:00.000Z" },
  ])("rejects classification scope %o", (change) => {
    expect(() => validateClassificationScope({ ...scope, ...change } as never)).toThrow(
      MaintenanceUsageError,
    )
  })

  it("accepts the largest bigint ID", () => {
    expect(() =>
      validateClassificationScope({ ...scope, maxId: "9223372036854775807" }),
    ).not.toThrow()
  })

  it("validates the scope before counting candidates", async () => {
    const pool = { query: vi.fn() } as unknown as Pool
    await expect(
      previewReportClassification(pool, { ...scope, maxId: "0" }),
    ).rejects.toBeInstanceOf(MaintenanceUsageError)
    expect(pool.query).not.toHaveBeenCalled()
  })
})

describe("maintenance arguments", () => {
  it("keeps maintenance dry by default with an explicit environment", () => {
    expect(parseMaintenanceArgs(["purge", "--environment", "production"]).execute).toBe(false)
    expect(parseMaintenanceArgs(["--", "purge", "--environment", "staging", "--execute"])).toEqual({
      command: "purge",
      execute: true,
      environment: "staging",
      values: { "--environment": "staging" },
    })
  })

  it.each([
    [[]],
    [["delete", "--environment", "staging"]],
    [["purge"]],
    [["purge", "--environment", "prod"]],
    [["purge", "--environment", "production", "--environment", "staging"]],
    [["purge", "--environment", "staging", "--execute", "--execute"]],
    [["purge", "--environment", "staging", "--max-id", "1"]],
    [["purge", "--environment", "--execute"]],
    [["purge", "--environment", "staging", "--force"]],
  ])("rejects %j", (args) => {
    expect(() => parseMaintenanceArgs(args)).toThrow(MaintenanceUsageError)
  })
})

describe("maintenance CLI", () => {
  beforeEach(() => vi.stubEnv("DATABASE_URL", "postgres://unused/unit"))

  function cliPool(...results: unknown[]) {
    const { connect, client } = fakePool()
    const query = vi.fn()
    for (const result of results) query.mockResolvedValueOnce(result)
    const pool = { connect, query, end: vi.fn() }
    vi.mocked(createPool).mockReturnValue(pool as unknown as Pool)
    return { pool, client, query }
  }

  const printed = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls.map(([line]) => JSON.parse(line as string))

  it.each(["28P01", "3D000", "42P01", "28P01\n", "invalid", 28001, undefined])(
    "prints only validated SQLSTATE for pre-run database code %s",
    (code) => {
      const error = Object.assign(new Error("secret report text"), {
        code,
        detail: "private row data",
      })
      const message = maintenanceFailureMessage(error)
      expect(message).toBe(
        code === "28P01" || code === "3D000" || code === "42P01"
          ? `error_report_maintenance_failed pgCode=${code}`
          : "error_report_maintenance_failed",
      )
      expect(message).not.toMatch(/secret|private/)
    },
  )

  it.each([undefined, ""])("reports missing DATABASE_URL after secrets load (%s)", async (url) => {
    vi.stubEnv("OBSIDION_TIER", "dev")
    vi.stubEnv("DATABASE_URL", url)
    const error = await runMaintenance(["purge", "--environment", "staging"]).catch(
      (error: unknown) => error,
    )
    expect(error).toBeInstanceOf(MaintenanceUsageError)
    expect(maintenanceFailureMessage(error)).toBe("DATABASE_URL is required")
    expect(loadSecretsIntoEnv).toHaveBeenCalledWith({
      environment: "dev",
      service: "zkmoney-api",
      override: true,
    })
    expect(createPool).not.toHaveBeenCalled()
  })

  const classifyArgs = [
    "classify",
    "--environment",
    "staging",
    "--from",
    scope.from,
    "--to",
    scope.to,
    "--max-id",
    scope.maxId,
  ]

  it("prints fixed usage diagnostics and hides unexpected exception text", async () => {
    const error = await runMaintenance(["purge"]).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(MaintenanceUsageError)
    expect(maintenanceFailureMessage(error)).toBe(
      "Explicit --environment staging|production is required",
    )
    expect(maintenanceFailureMessage(new Error("secret report text"))).toBe(
      "error_report_maintenance_failed",
    )
    expect(loadSecretsIntoEnv).not.toHaveBeenCalled()
    expect(createPool).not.toHaveBeenCalled()
  })

  it("validates classification dates and evidence before loading secrets or connecting", async () => {
    vi.stubEnv("OBSIDION_TIER", "staging")
    await expect(
      runMaintenance(classifyArgs.map((arg) => (arg.startsWith("2026-") ? "nope" : arg))),
    ).rejects.toThrow("Classification dates must be exact UTC timestamps with milliseconds")
    await expect(runMaintenance([...classifyArgs, "--execute"])).rejects.toThrow(
      "--evidence is required for classification execution",
    )
    const dir = mkdtempSync(join(tmpdir(), "report-maintenance-"))
    const unreadable = join(dir, "missing.json")
    await expect(
      runMaintenance([...classifyArgs, "--execute", "--evidence", unreadable]),
    ).rejects.toThrow("Unable to read classification evidence JSON")
    const mismatched = join(dir, "mismatched.json")
    writeFileSync(mismatched, JSON.stringify({ ...evidence, maxId: "1" }))
    for (const execute of [["--execute"], []]) {
      await expect(
        runMaintenance([...classifyArgs, ...execute, "--evidence", mismatched]),
      ).rejects.toThrow("Verified provenance and stopped-worker evidence")
    }
    await expect(runMaintenance([...classifyArgs, "--evidence", unreadable])).rejects.toThrow(
      "Unable to read classification evidence JSON",
    )
    expect(loadSecretsIntoEnv).not.toHaveBeenCalled()
    expect(createPool).not.toHaveBeenCalled()
  })

  it.each([
    ["dev", "staging", "dev"],
    ["staging", "staging", "staging"],
    ["prod", "production", "prod"],
  ])(
    "uses the %s secrets tier for %s and counts remaining expired rows",
    async (tier, environment, expectedTier) => {
      vi.stubEnv("OBSIDION_TIER", tier)
      vi.stubEnv("DATABASE_URL", undefined)
      vi.mocked(loadSecretsIntoEnv).mockImplementationOnce(async () => {
        vi.stubEnv("DATABASE_URL", "postgres://unused/from-secrets")
      })
      const { pool, client, query } = cliPool(
        { rows: [{ report_environment: environment }] },
        { rows: [{ expired: "12" }] },
        { rows: [{ expired: "0" }] },
      )
      const log = vi.spyOn(console, "log").mockImplementation(() => {})
      await runMaintenance(["purge", "--environment", environment!, "--execute"])
      expect(loadSecretsIntoEnv).toHaveBeenCalledWith({
        environment: expectedTier,
        service: "zkmoney-api",
        override: true,
      })
      expect(query.mock.calls[1]).toEqual(query.mock.calls[2])
      expect(query.mock.calls[1][0]).toContain("$1 * interval '1 day'")
      expect(query.mock.calls[1][1]).toEqual([PURGE_AFTER_DAYS])
      expect(printed(log)).toContainEqual({
        action: "error_report_retention_remaining",
        environment,
        expired: "0",
      })
      expect(client.release).toHaveBeenCalled()
      expect(pool.end).toHaveBeenCalled()
    },
  )

  it("previews a purge without deleting", async () => {
    vi.stubEnv("OBSIDION_TIER", "staging")
    const { pool, query } = cliPool(
      { rows: [{ report_environment: "staging" }] },
      { rows: [{ expired: "7" }] },
    )
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    await runMaintenance(["purge", "--environment", "staging"])
    expect(printed(log)).toEqual([
      { action: "error_report_retention_preview", environment: "staging", expired: "7" },
    ])
    expect(query).toHaveBeenCalledTimes(2)
    expect(pool.connect).not.toHaveBeenCalled()
    expect(pool.end).toHaveBeenCalled()
  })

  it("previews a classification without updating", async () => {
    vi.stubEnv("OBSIDION_TIER", "staging")
    const { pool, query } = cliPool(
      { rows: [{ report_environment: "staging" }] },
      { rows: [{ eligible: "3", firstId: "4", lastId: "6" }] },
    )
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    await runMaintenance(classifyArgs)
    expect(printed(log)).toEqual([
      {
        action: "error_report_classification_preview",
        environment: "staging",
        eligible: "3",
        firstId: "4",
        lastId: "6",
      },
    ])
    expect(query.mock.calls[1][1]).toEqual([scope.from, scope.to, scope.maxId])
    expect(pool.connect).not.toHaveBeenCalled()
  })

  it("previews a classification with matching evidence without updating", async () => {
    vi.stubEnv("OBSIDION_TIER", "staging")
    const file = join(mkdtempSync(join(tmpdir(), "report-maintenance-")), "evidence.json")
    writeFileSync(file, JSON.stringify(evidence))
    const { pool, query } = cliPool(
      { rows: [{ report_environment: "staging" }] },
      { rows: [{ eligible: "3", firstId: "4", lastId: "6" }] },
    )
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    await runMaintenance([...classifyArgs, "--evidence", file])
    expect(printed(log).map((line) => line.action)).toEqual(["error_report_classification_preview"])
    expect(query).toHaveBeenCalledTimes(2)
    expect(pool.connect).not.toHaveBeenCalled()
  })

  it.each([
    ["prod", "staging"],
    ["staging", "production"],
    ["dev", "production"],
    ["unknown", "staging"],
  ])("rejects tier %s for %s before loading secrets", async (tier, environment) => {
    vi.stubEnv("OBSIDION_TIER", tier)
    await expect(runMaintenance(["purge", "--environment", environment])).rejects.toBeInstanceOf(
      MaintenanceUsageError,
    )
    expect(loadSecretsIntoEnv).not.toHaveBeenCalled()
    expect(createPool).not.toHaveBeenCalled()
  })

  it.each([undefined, "", "unknown"])(
    "rejects absent or invalid deployment tier %s for every maintenance operation",
    async (tier) => {
      vi.stubEnv("OBSIDION_TIER", tier)
      for (const environment of ["staging", "production"]) {
        for (const command of ["purge", "classify"]) {
          for (const execute of [false, true]) {
            await expect(
              runMaintenance([
                command,
                "--environment",
                environment,
                ...(execute ? ["--execute"] : []),
              ]),
            ).rejects.toThrow(/OBSIDION_TIER/)
          }
        }
      }
      expect(loadSecretsIntoEnv).not.toHaveBeenCalled()
      expect(createPool).not.toHaveBeenCalled()
    },
  )

  it.each([[[{ report_environment: "production" }]], [[]]])(
    "refuses a database policy of %j before reading reports",
    async (rows) => {
      vi.stubEnv("OBSIDION_TIER", "staging")
      const { pool, query } = cliPool({ rows })
      const error = await runMaintenance(["purge", "--environment", "staging", "--execute"]).catch(
        (error: unknown) => error,
      )
      expect(error).toBeInstanceOf(MaintenanceUsageError)
      expect(maintenanceFailureMessage(error)).toBe(
        "Database provenance does not match selected environment",
      )
      expect(query).toHaveBeenCalledTimes(1)
      expect(pool.connect).not.toHaveBeenCalled()
      expect(pool.end).toHaveBeenCalled()
    },
  )

  describe("counts around a write", () => {
    const failure = (code: unknown) =>
      Object.assign(new Error("secret report text"), { code, detail: "private row data" })
    const timedOut = (action: string) => ({
      action,
      environment: "staging",
      outcome: "failed",
      pgCode: "57014",
    })

    // Counts use pool.query; the run uses its own client and commits one batch per statement.
    function writePool(counts: (object | Error)[], batches: (number | Error)[]) {
      const client = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] }
          if (sql.includes("cloud_console_policy"))
            return { rows: [{ report_environment: "staging" }] }
          if (sql.includes("pg_advisory_unlock")) return { rows: [] }
          const next = batches.shift() ?? 0
          if (next instanceof Error) throw next
          return { rows: [], rowCount: next }
        }),
        release: vi.fn(),
      }
      const query = vi.fn(async (sql: string) => {
        if (sql.includes("cloud_console_policy"))
          return { rows: [{ report_environment: "staging" }] }
        const next = counts.shift()
        if (next instanceof Error) throw next
        return { rows: [next] }
      })
      const pool = { connect: vi.fn(async () => client), query, end: vi.fn() }
      vi.mocked(createPool).mockReturnValue(pool as unknown as Pool)
      return { pool, client, query }
    }

    function evidenceArgs() {
      const file = join(mkdtempSync(join(tmpdir(), "report-maintenance-")), "evidence.json")
      writeFileSync(file, JSON.stringify(evidence))
      return [...classifyArgs, "--execute", "--evidence", file]
    }

    const commands = [
      {
        command: "purge",
        action: "error_report_retention",
        args: () => ["purge", "--environment", "staging", "--execute"],
        before: { expired: "2" },
        after: { expired: "0" },
      },
      {
        command: "classify",
        action: "error_report_classification",
        args: evidenceArgs,
        before: { eligible: "2", firstId: "4", lastId: "5" },
        after: { eligible: "0", firstId: null, lastId: null },
      },
    ]

    beforeEach(() => vi.stubEnv("OBSIDION_TIER", "staging"))

    it.each(commands)(
      "runs a requested $command when the preview count times out",
      async ({ action, args, after }) => {
        const { client } = writePool([failure("57014"), after], [2, 0])
        const log = vi.spyOn(console, "log").mockImplementation(() => {})
        await runMaintenance(args())
        expect(printed(log)).toEqual([
          timedOut(`${action}_preview`),
          expect.objectContaining({ action, outcome: "complete", rows: 2, batches: 2 }),
          { action: `${action}_remaining`, environment: "staging", ...after },
        ])
        expect(client.release).toHaveBeenCalledWith(false)
      },
    )

    it.each(commands)(
      "keeps a completed $command successful when the remaining count times out",
      async ({ action, args, before }) => {
        writePool([before, failure("57014")], [2, 2, 0])
        const log = vi.spyOn(console, "log").mockImplementation(() => {})
        await runMaintenance(args())
        expect(printed(log)).toEqual([
          { action: `${action}_preview`, environment: "staging", ...before },
          expect.objectContaining({ action, outcome: "complete", rows: 4, batches: 3 }),
          timedOut(`${action}_remaining`),
        ])
      },
    )

    it.each(commands)(
      "still fails a $command whose write fails after a count timeout",
      async ({ action, args }) => {
        const { query, client } = writePool([failure("57014")], [2, failure("42501")])
        const log = vi.spyOn(console, "log").mockImplementation(() => {})
        const error = await runMaintenance(args()).catch((error: unknown) => error)
        expect(maintenanceFailureMessage(error)).toBe(
          "error_report_maintenance_failed pgCode=42501",
        )
        expect(printed(log)).toEqual([
          timedOut(`${action}_preview`),
          expect.objectContaining({
            action,
            outcome: "failed",
            pgCode: "42501",
            rows: 2,
            batches: 1,
          }),
        ])
        // Policy and preview only: no remaining count after a failed write.
        expect(query).toHaveBeenCalledTimes(2)
        expect(client.release).toHaveBeenCalledWith(true)
      },
    )

    it.each(["not-a-code", "57014\n", undefined])(
      "prints only a validated SQLSTATE for a failed count (code %s)",
      async (code) => {
        writePool([{ expired: "1" }, failure(code)], [1, 0])
        const log = vi.spyOn(console, "log").mockImplementation(() => {})
        await runMaintenance(["purge", "--environment", "staging", "--execute"])
        expect(printed(log).at(-1)).toEqual({
          action: "error_report_retention_remaining",
          environment: "staging",
          outcome: "failed",
        })
        expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|private/)
      },
    )

    it("fails a preview whose count fails, before any write", async () => {
      const { pool } = writePool([failure("57014")], [])
      const log = vi.spyOn(console, "log").mockImplementation(() => {})
      const error = await runMaintenance(["purge", "--environment", "staging"]).catch(
        (error: unknown) => error,
      )
      expect(maintenanceFailureMessage(error)).toBe("error_report_maintenance_failed pgCode=57014")
      expect(log).not.toHaveBeenCalled()
      expect(pool.connect).not.toHaveBeenCalled()
      expect(pool.end).toHaveBeenCalled()
    })
  })
})
