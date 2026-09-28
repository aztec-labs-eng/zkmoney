import { z } from "zod"
import type { Pool } from "../db/pool.js"
import { metricsEnvironment } from "../environment.js"

export class BackfillUsageError extends Error {}

export const backfillOptionsSchema = z
  .object({
    environment: z.enum(["staging", "production"]),
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    afterId: z
      .string()
      .regex(/^(0|[1-9]\d{0,18})$/)
      .default("0"),
    limit: z.number().int().min(1).max(10_000),
    classifyLegacy: z.boolean().default(false),
    apply: z.boolean().default(false),
  })
  .refine((o) => Date.parse(o.from) < Date.parse(o.to), "from must precede to")
export type BackfillOptions = z.infer<typeof backfillOptionsSchema>

export function parseBackfillArgs(argv: string[]): BackfillOptions {
  const values: Record<string, unknown> = {}
  const names: Record<string, string> = {
    "--env": "environment",
    "--from": "from",
    "--to": "to",
    "--after-id": "afterId",
    "--limit": "limit",
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    const key =
      arg === "--apply" ? "apply" : arg === "--classify-legacy" ? "classifyLegacy" : names[arg]
    if (!key || key in values) throw new BackfillUsageError(`Unknown or repeated argument: ${arg}`)
    values[key] = key === "apply" || key === "classifyLegacy" ? true : argv[++i]
    if (key === "limit") values[key] = Number(values[key])
  }
  return backfillOptionsSchema.parse(values)
}

export function backfillTier(environment: BackfillOptions["environment"], env = process.env) {
  const tier = env.OBSIDION_TIER
  if (tier !== "dev" && tier !== "staging" && tier !== "prod") {
    throw new BackfillUsageError("Set OBSIDION_TIER explicitly to dev, staging, or prod")
  }
  if (metricsEnvironment(env) !== environment) {
    throw new BackfillUsageError("OBSIDION_TIER must match --env; production requires prod")
  }
  return tier
}

/** Usage errors are safe to print; infrastructure failures expose only their error code. */
export function backfillErrorMessage(error: unknown): string {
  if (error instanceof z.ZodError || error instanceof BackfillUsageError) return error.message
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined
  const suffix = typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? ` (${code})` : ""
  return `Error-report backfill failed${suffix}; verify tier credentials and migration 008`
}

/**
 * Mark unattempted rows in a bounded page as historical. Classified pending rows are already eligible
 * for the live worker, so marking races with its next claim and does not bound delivery.
 */
export async function backfillErrorReports(pool: Pool, input: BackfillOptions) {
  const options = backfillOptionsSchema.parse(input)
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    const { rows } = await client.query<{ id: string; report_environment: string | null }>(
      `SELECT id, report_environment FROM error_reports
       WHERE id > $1::bigint AND created_at >= $2 AND created_at < $3
         AND created_at >= now() - interval '90 days'
         AND (report_environment = $4 OR (report_environment IS NULL AND $5))
       ORDER BY id LIMIT $6 FOR UPDATE`,
      [
        options.afterId,
        options.from,
        options.to,
        options.environment,
        options.classifyLegacy,
        options.limit,
      ],
    )
    let queued = 0
    if (options.apply && rows.length) {
      const result = await client.query(
        `UPDATE error_reports SET report_environment = $2, posthog_historical = true
         WHERE id = ANY($1::bigint[]) AND posthog_attempts = 0 AND posthog_delivered_at IS NULL
           AND posthog_payload IS NULL AND posthog_historical = false`,
        [rows.map((row) => row.id), options.environment],
      )
      queued = result.rowCount ?? 0
    }
    await client.query(options.apply ? "COMMIT" : "ROLLBACK")
    return {
      scanned: rows.length,
      queued,
      legacy: rows.filter((r) => r.report_environment === null).length,
      nextAfterId: rows.at(-1)?.id ?? options.afterId,
      apply: options.apply,
    }
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally {
    client.release()
  }
}
