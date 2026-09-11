import { afterEach, describe, expect, it, vi } from "vitest"
import type { Pool } from "pg"
import {
  purgeErrorReports,
  startErrorReportRetentionJob,
  validateClassificationEvidence,
} from "../src/maintenance/errorReports.js"
import { parseMaintenanceArgs } from "../src/maintenance/errorReportsCli.js"

afterEach(() => vi.useRealTimers())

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
    })
    expect(client.query.mock.calls.filter(([sql]) => sql.startsWith("WITH expired"))).toHaveLength(
      3,
    )
    expect(client.query.mock.calls.at(-1)?.[0]).toContain("pg_advisory_unlock")
    expect(client.release).toHaveBeenCalledWith(false)
  })
  it("reports fixed failure codes without database error content", async () => {
    const { pool, client } = fakePool()
    client.query.mockRejectedValueOnce(new Error("secret report text"))
    const log = vi.fn()
    await expect(purgeErrorReports(pool, { log })).rejects.toThrow("maintenance_failed")
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret")
    expect(client.release).toHaveBeenCalledWith(true)
  })
  it("skips a lock held by another replica", async () => {
    const { pool, client } = fakePool()
    client.query.mockResolvedValueOnce({ rows: [{ locked: false }] })
    expect(await purgeErrorReports(pool, { log: vi.fn() })).toMatchObject({
      outcome: "busy",
      rows: 0,
    })
    expect(client.query).toHaveBeenCalledTimes(1)
  })
  it("schedules the approved job and stops future runs on shutdown", async () => {
    vi.useFakeTimers()
    const { pool, client } = fakePool()
    const stop = startErrorReportRetentionJob(pool, {
      enabled: true,
      intervalMs: 60_000,
      log: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(client.release).toHaveBeenCalledTimes(1)
    await stop()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(client.release).toHaveBeenCalledTimes(1)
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
