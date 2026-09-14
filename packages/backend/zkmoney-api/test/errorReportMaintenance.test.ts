import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Pool } from "pg"
import { CLOUD_CONSOLE_LIMITS } from "@obsidion/core/constants"
import { loadSecretsIntoEnv } from "../../src/secrets/index.js"
import { createPool } from "../src/db/pool.js"
import {
  MaintenanceUsageError,
  purgeErrorReports,
  validateClassificationEvidence,
} from "../src/maintenance/errorReports.js"
import {
  maintenanceFailureMessage,
  parseMaintenanceArgs,
  runMaintenance,
} from "../src/maintenance/errorReportsCli.js"

vi.mock("../../src/secrets/index.js", () => ({ loadSecretsIntoEnv: vi.fn() }))
vi.mock("../src/db/pool.js", () => ({ createPool: vi.fn() }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function fakePool(rowCount = 0) {
  const client = {
    query: vi.fn(async (sql: string) =>
      sql.includes("pg_try_advisory_lock") ? { rows: [{ locked: true }] } : { rows: [], rowCount },
    ),
    release: vi.fn(),
  }
  return { pool: { connect: vi.fn(async () => client) } as unknown as Pool, client }
}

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
    expect(client.query.mock.calls.filter(([sql]) => sql.startsWith("WITH expired"))).toHaveLength(
      3,
    )
    expect(client.query.mock.calls.at(-1)?.[0]).toContain("pg_advisory_unlock")
    expect(client.release).toHaveBeenCalledWith(false)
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
  it("reports exhaustion when the time budget stops a run", async () => {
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
  it("skips a lock held by another replica", async () => {
    const { pool, client } = fakePool()
    client.query.mockResolvedValueOnce({ rows: [{ locked: false }] })
    expect(await purgeErrorReports(pool, { log: vi.fn() })).toMatchObject({
      outcome: "busy",
      exhausted: false,
      rows: 0,
    })
    expect(client.query).toHaveBeenCalledTimes(1)
  })
  it("requires evidence for the exact classification scope", () => {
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
    expect(() => validateClassificationEvidence(scope, evidence)).not.toThrow()
    for (const change of [
      { environment: "production" },
      { maxId: "1" },
      { evidenceReferences: [] },
      { verifiedBy: "" },
      { workersStoppedAt: "2099-01-01T00:00:00Z" },
    ]) {
      expect(() =>
        validateClassificationEvidence(scope, { ...evidence, ...change } as never),
      ).toThrow()
    }
  })
  it("keeps maintenance dry by default with an explicit environment", () => {
    expect(parseMaintenanceArgs(["purge", "--environment", "production"]).execute).toBe(false)
    expect(() => parseMaintenanceArgs(["purge"])).toThrow()
    expect(() =>
      parseMaintenanceArgs(["purge", "--environment", "production", "--environment", "staging"]),
    ).toThrow()
    expect(() =>
      parseMaintenanceArgs(["purge", "--environment", "staging", "--execute", "--execute"]),
    ).toThrow()
  })
})

describe("maintenance CLI", () => {
  beforeEach(() => vi.stubEnv("DATABASE_URL", "postgres://unused/unit"))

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
    "2026-01-01T00:00:00.000Z",
    "--to",
    "2026-02-01T00:00:00.000Z",
    "--max-id",
    "1",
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
      const { pool: maintenancePool, client } = fakePool()
      const query = vi
        .fn()
        .mockResolvedValueOnce({ rows: [{ report_environment: environment }] })
        .mockResolvedValueOnce({ rows: [{ expired: "12" }] })
        .mockResolvedValueOnce({ rows: [{ expired: "0" }] })
      const pool = { ...maintenancePool, query, end: vi.fn() }
      vi.mocked(createPool).mockReturnValue(pool as unknown as Pool)
      const log = vi.spyOn(console, "log").mockImplementation(() => {})
      await runMaintenance(["purge", "--environment", environment!, "--execute"])
      expect(loadSecretsIntoEnv).toHaveBeenCalledWith({
        environment: expectedTier,
        service: "zkmoney-api",
        override: true,
      })
      expect(query.mock.calls[1]).toEqual(query.mock.calls[2])
      expect(query.mock.calls[1][0]).toContain("$1 * interval '1 day'")
      expect(query.mock.calls[1][1]).toEqual([CLOUD_CONSOLE_LIMITS.retentionDays])
      expect(log.mock.calls.map(([line]) => JSON.parse(line))).toContainEqual({
        action: "error_report_retention_remaining",
        environment,
        expired: "0",
      })
      expect(client.release).toHaveBeenCalled()
      expect(pool.end).toHaveBeenCalled()
    },
  )

  it.each([
    ["prod", "staging"],
    ["dev", "production"],
    ["unknown", "staging"],
  ])("rejects tier %s for %s before loading secrets", async (tier, environment) => {
    vi.stubEnv("OBSIDION_TIER", tier)
    await expect(runMaintenance(["purge", "--environment", environment])).rejects.toBeInstanceOf(
      MaintenanceUsageError,
    )
    expect(loadSecretsIntoEnv).not.toHaveBeenCalled()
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

  it("keeps a database provenance mismatch as a fixed usage diagnostic", async () => {
    vi.stubEnv("OBSIDION_TIER", "staging")
    const pool = {
      query: vi.fn().mockResolvedValue({ rows: [{ report_environment: "production" }] }),
      end: vi.fn(),
    }
    vi.mocked(createPool).mockReturnValue(pool as unknown as Pool)
    const error = await runMaintenance(["purge", "--environment", "staging"]).catch(
      (error: unknown) => error,
    )
    expect(error).toBeInstanceOf(MaintenanceUsageError)
    expect(maintenanceFailureMessage(error)).toBe(
      "Database provenance does not match selected environment",
    )
    expect(pool.end).toHaveBeenCalled()
  })
})
