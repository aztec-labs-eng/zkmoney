import { z } from "zod"
import type { Pool } from "../db/pool.js"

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
    if (!key || key in values) throw new Error(`Unknown or repeated argument: ${arg}`)
    values[key] = key === "apply" || key === "classifyLegacy" ? true : argv[++i]
    if (key === "limit") values[key] = Number(values[key])
  }
  return backfillOptionsSchema.parse(values)
}

/** Enqueue a bounded page. Previously attempted exports keep their payload, identity and retry schedule. */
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
