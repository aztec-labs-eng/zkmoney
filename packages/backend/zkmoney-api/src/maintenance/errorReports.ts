import type { Pool, PoolClient } from "pg"
import { CLOUD_CONSOLE_LIMITS } from "@obsidion/core/constants"

const RETENTION_LOCK = 92292701
const CLASSIFICATION_LOCK = 92292702
export type MaintenanceEvent = {
  action: "error_report_retention" | "error_report_classification"
  outcome: "complete" | "busy" | "failed"
  rows: number
  batches: number
  durationMs: number
  exhausted: boolean
  pgCode?: string
  code?: "maintenance_failed"
}
export class MaintenanceUsageError extends Error {}

export function sqlState(error: unknown): string | undefined {
  const failure = error as { code?: unknown; pgCode?: unknown } | null
  for (const code of [failure?.pgCode, failure?.code]) {
    if (typeof code === "string" && code.length === 5 && /^[0-9A-Z]{5}$/.test(code)) return code
  }
  return undefined
}

export type MaintenanceLog = (event: MaintenanceEvent) => void
const defaultLog: MaintenanceLog = (event) => console.log(JSON.stringify(event))

function budgets(batchSize = 500, maxBatches = 10) {
  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 1000 ||
    !Number.isInteger(maxBatches) ||
    maxBatches < 1 ||
    maxBatches > 20
  ) {
    throw new MaintenanceUsageError("Invalid maintenance batch budget")
  }
  return { batchSize, maxBatches }
}

async function boundedRun(
  pool: Pool,
  lock: number,
  action: MaintenanceEvent["action"],
  maxBatches: number,
  batch: (client: PoolClient) => Promise<number>,
  log: MaintenanceLog,
): Promise<MaintenanceEvent> {
  const started = Date.now()
  let client: PoolClient | undefined
  let locked = false
  let destroy = false
  let rows = 0
  let batches = 0
  try {
    client = await pool.connect()
    locked = (await client.query("SELECT pg_try_advisory_lock($1) AS locked", [lock])).rows[0]
      .locked
    if (!locked) {
      const event: MaintenanceEvent = {
        action,
        outcome: "busy",
        rows,
        batches,
        durationMs: Date.now() - started,
        exhausted: false,
      }
      log(event)
      return event
    }
    let exhausted = true
    while (batches < maxBatches && Date.now() - started < 30_000) {
      const count = await batch(client)
      rows += count
      batches++
      if (count === 0) {
        exhausted = false
        break
      }
    }
    const event: MaintenanceEvent = {
      action,
      outcome: "complete",
      exhausted,
      rows,
      batches,
      durationMs: Date.now() - started,
    }
    log(event)
    return event
  } catch (error) {
    destroy = true
    const pgCode = sqlState(error)
    const diagnostics = pgCode ? { pgCode } : {}
    log({
      action,
      outcome: "failed",
      exhausted: false,
      ...diagnostics,
      rows,
      batches,
      durationMs: Date.now() - started,
      code: "maintenance_failed",
    })
    if (error instanceof MaintenanceUsageError) throw error
    throw Object.assign(new Error("maintenance_failed"), diagnostics)
  } finally {
    if (client) {
      if (locked && !destroy) {
        try {
          await client.query("SELECT pg_advisory_unlock($1)", [lock])
        } catch {
          destroy = true
        }
      }
      client.release(destroy)
    }
  }
}

export async function purgeErrorReports(
  pool: Pool,
  options: { batchSize?: number; maxBatches?: number; log?: MaintenanceLog } = {},
) {
  const { batchSize, maxBatches } = budgets(options.batchSize, options.maxBatches)
  return boundedRun(
    pool,
    RETENTION_LOCK,
    "error_report_retention",
    maxBatches,
    async (client) => {
      const result = await client.query(
        `WITH expired AS (
      SELECT id FROM error_reports WHERE created_at < statement_timestamp() - ($1 * interval '1 day')
      ORDER BY created_at, id LIMIT $2 FOR UPDATE SKIP LOCKED
    ) DELETE FROM error_reports r USING expired e WHERE r.id=e.id`,
        [CLOUD_CONSOLE_LIMITS.retentionDays, batchSize],
      )
      return result.rowCount ?? 0
    },
    options.log ?? defaultLog,
  )
}

export function startErrorReportRetentionJob(
  pool: Pool,
  options: { enabled?: boolean; intervalMs?: number; log?: MaintenanceLog } = {},
) {
  const enabled = options.enabled ?? process.env.ERROR_REPORT_RETENTION_ENABLED === "true"
  if (!enabled) return async () => {}
  const intervalMs = options.intervalMs ?? 86_400_000
  if (!Number.isFinite(intervalMs) || intervalMs < 60_000)
    throw new MaintenanceUsageError("Invalid retention schedule")
  let stopped = false
  let active: Promise<unknown> | undefined
  let timer: ReturnType<typeof setTimeout>
  const tick = () => {
    if (stopped) return
    active = purgeErrorReports(pool, { log: options.log })
      .catch(() => undefined)
      .finally(() => {
        active = undefined
        if (!stopped) {
          timer = setTimeout(tick, intervalMs)
          timer.unref()
        }
      })
  }
  timer = setTimeout(tick, 60_000)
  timer.unref()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await active
  }
}

export interface ClassificationScope {
  environment: "staging" | "production"
  from: string
  to: string
  maxId: string
}
export interface ClassificationEvidence {
  environment: "staging" | "production"
  verifiedBy: string
  evidenceReferences: string[]
  workersStoppedAt: string
  from: string
  to: string
  maxId: string
}

export function validateClassificationScope(scope: ClassificationScope) {
  if (
    !scope ||
    !["staging", "production"].includes(scope.environment) ||
    typeof scope.maxId !== "string" ||
    !/^[1-9]\d{0,18}$/.test(scope.maxId) ||
    BigInt(scope.maxId) > 9223372036854775807n
  )
    throw new MaintenanceUsageError("Invalid classification scope")
  for (const value of [scope.from, scope.to]) {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value
    )
      throw new MaintenanceUsageError(
        "Classification dates must be exact UTC timestamps with milliseconds",
      )
  }
  if (scope.from >= scope.to) throw new MaintenanceUsageError("Invalid classification range")
}

export function validateClassificationEvidence(
  scope: ClassificationScope,
  evidence: ClassificationEvidence,
) {
  validateClassificationScope(scope)
  if (
    !evidence ||
    evidence.environment !== scope.environment ||
    evidence.from !== scope.from ||
    evidence.to !== scope.to ||
    evidence.maxId !== scope.maxId ||
    typeof evidence.verifiedBy !== "string" ||
    !evidence.verifiedBy.trim() ||
    !Array.isArray(evidence.evidenceReferences) ||
    evidence.evidenceReferences.length === 0 ||
    evidence.evidenceReferences.some((ref) => typeof ref !== "string" || !ref.trim()) ||
    typeof evidence.workersStoppedAt !== "string" ||
    !Number.isFinite(Date.parse(evidence.workersStoppedAt)) ||
    Date.parse(evidence.workersStoppedAt) > Date.now()
  ) {
    throw new MaintenanceUsageError(
      "Verified provenance and stopped-worker evidence matching this exact scope are required",
    )
  }
}

const classificationPredicate =
  "report_environment IS NULL AND created_at >= $1::timestamptz AND created_at < $2::timestamptz AND id <= $3::bigint"
const scopeValues = (scope: ClassificationScope) => [scope.from, scope.to, scope.maxId]

export async function previewReportClassification(pool: Pool, scope: ClassificationScope) {
  validateClassificationScope(scope)
  const result = await pool.query(
    `SELECT count(*)::text AS eligible, min(id)::text AS "firstId", max(id)::text AS "lastId" FROM error_reports WHERE ${classificationPredicate}`,
    scopeValues(scope),
  )
  return result.rows[0] as { eligible: string; firstId: string | null; lastId: string | null }
}

export async function classifyErrorReports(
  pool: Pool,
  scope: ClassificationScope,
  evidence: ClassificationEvidence,
  options: { batchSize?: number; maxBatches?: number; log?: MaintenanceLog } = {},
) {
  validateClassificationEvidence(scope, evidence)
  const { batchSize, maxBatches } = budgets(options.batchSize, options.maxBatches)
  return boundedRun(
    pool,
    CLASSIFICATION_LOCK,
    "error_report_classification",
    maxBatches,
    async (client) => {
      const policy = await client.query(
        "SELECT report_environment FROM cloud_console_policy WHERE singleton",
      )
      if (policy.rows[0]?.report_environment !== scope.environment)
        throw new MaintenanceUsageError("Database environment differs from verified scope")
      const result = await client.query(
        `WITH candidates AS (
      SELECT id FROM error_reports WHERE ${classificationPredicate}
      ORDER BY id LIMIT $4 FOR UPDATE SKIP LOCKED
    ) UPDATE error_reports r SET report_environment=$5 FROM candidates c WHERE r.id=c.id AND r.report_environment IS NULL`,
        [...scopeValues(scope), batchSize, scope.environment],
      )
      return result.rowCount ?? 0
    },
    options.log ?? defaultLog,
  )
}
