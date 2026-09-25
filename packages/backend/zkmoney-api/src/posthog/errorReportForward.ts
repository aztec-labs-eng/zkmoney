import { randomUUID } from "node:crypto"
import type { Pool } from "../db/pool.js"
import { posthogDestination } from "./environment.js"
import {
  exportErrorReport,
  type ExportedErrorReport,
  type StoredErrorReport,
} from "./errorReportExport.js"
import { isPosthogAck } from "./forwarder.js"

type Destination = NonNullable<ReturnType<typeof posthogDestination>>
interface ClaimedReport extends StoredErrorReport {
  id: string
  posthog_payload: ExportedErrorReport | null
  posthog_historical: boolean
}

/** Durable leases cover process death; the frozen payload makes retries identical across deploys. */
export class ErrorReportForwarder {
  private timer?: ReturnType<typeof setInterval>
  private active?: Promise<number>

  constructor(
    private readonly pool: Pool,
    private readonly destination: Destination,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  start(): void {
    if (this.timer) return
    const tick = () =>
      void this.runOnce().catch((error: unknown) => {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined
        const safeCode =
          typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? code : "unknown"
        console.error(`[error-report-forward] run_failed (${safeCode})`)
      })
    this.timer = setInterval(tick, 5_000)
    this.timer.unref?.()
    tick()
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    this.timer = undefined
    await this.active?.catch(() => {})
  }

  runOnce(): Promise<number> {
    this.active ??= this.deliver().finally(() => {
      this.active = undefined
    })
    return this.active
  }

  private async claim(token: string): Promise<ClaimedReport[]> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      const { rows } = await client.query<ClaimedReport>(
        `SELECT * FROM error_reports
         WHERE report_environment = $1 AND posthog_delivered_at IS NULL
           AND posthog_next_attempt_at <= now()
           AND (posthog_lease_until IS NULL OR posthog_lease_until <= now())
           AND created_at >= now() - interval '90 days'
         ORDER BY posthog_historical, posthog_next_attempt_at, id LIMIT 50 FOR UPDATE SKIP LOCKED`,
        [this.destination.environment],
      )
      for (const row of rows) {
        row.posthog_payload ??= exportErrorReport(row)
        await client.query(
          `UPDATE error_reports SET posthog_payload = $2, posthog_attempts = posthog_attempts + 1,
             posthog_lease_token = $3, posthog_lease_until = now() + interval '60 seconds',
             posthog_next_attempt_at = now() + LEAST(300, 5 * power(2, LEAST(posthog_attempts, 6))) * interval '1 second'
           WHERE id = $1`,
          [row.id, JSON.stringify(row.posthog_payload), token],
        )
      }
      await client.query("COMMIT")
      return rows
    } catch (error) {
      await client.query("ROLLBACK")
      throw error
    } finally {
      client.release()
    }
  }

  private async deliver(): Promise<number> {
    const token = randomUUID()
    const rows = await this.claim(token)
    let delivered = 0
    for (const historical of [false, true]) {
      const batch = rows.filter((row) => row.posthog_historical === historical)
      if (batch.length) delivered += await this.deliverBatch(batch, token)
    }
    return delivered
  }

  private async deliverBatch(rows: ClaimedReport[], token: string): Promise<number> {
    let error: string | null = "network_or_timeout"
    try {
      const response = await this.fetchFn(`${this.destination.host}/batch/`, {
        method: "POST",
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: this.destination.apiKey,
          historical_migration: rows[0].posthog_historical,
          batch: rows.map((row) => row.posthog_payload),
        }),
      })
      if (!response.ok) error = "http_error"
      else {
        const ack = await response.json().catch(() => null)
        error = isPosthogAck(ack) ? null : "invalid_acknowledgement"
      }
    } catch {
      // Response bodies and transport errors may contain request data; persist only fixed codes.
    }
    const result = await this.pool.query(
      `UPDATE error_reports SET
         posthog_delivered_at = CASE WHEN $2::text IS NULL THEN now() ELSE NULL END,
         posthog_last_error = $2, posthog_lease_token = NULL, posthog_lease_until = NULL
       WHERE posthog_lease_token = $1 AND id = ANY($3::bigint[])`,
      [token, error, rows.map((row) => row.id)],
    )
    if (error)
      console.warn(`[error-report-forward] ${error}; ${rows.length} reports retained for retry`)
    return error ? 0 : result.rowCount ?? 0
  }
}

export function startErrorReportForwardJob(pool: Pool, env: NodeJS.ProcessEnv = process.env) {
  const destination = posthogDestination(env)
  if (!destination) return undefined
  const job = new ErrorReportForwarder(pool, destination)
  job.start()
  return () => job.stop()
}
