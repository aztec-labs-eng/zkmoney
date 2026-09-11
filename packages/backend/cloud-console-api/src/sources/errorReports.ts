import type { Pool, QueryResultRow } from "pg"
import type {
  CloudConsoleErrorReportDetail,
  CloudConsoleQuery,
  CloudConsoleRecord,
  CloudConsoleSourceDescriptor,
} from "@obsidion/core/types"
import { buildQuery, CursorCodec, reportId, timestampSql } from "./query.js"
import type { SourceAdapter } from "./types.js"

export const errorReportsDescriptor: CloudConsoleSourceDescriptor = {
  id: "error-reports",
  label: "Error reports · Postgres",
  kind: "error-report",
  filters: ["from", "to", "platform", "appVersion", "context", "reportId", "search"],
  capabilities: { list: true, get: true, summarize: true, search: true },
}

// ORDER BY and the cursor predicate must name the bigint column, never the text output alias.
const columns = `r.id::text AS id, ${timestampSql(
  "r.created_at",
)} AS timestamp, r.title, r.message, r.context, r.platform, r.app_version`

export class ErrorReportsSource implements SourceAdapter<CloudConsoleErrorReportDetail> {
  readonly descriptor = errorReportsDescriptor
  private readonly codec: CursorCodec
  constructor(
    private readonly environment: string,
    private readonly pool: Pick<Pool, "query">,
    key: Buffer,
    private readonly reportEnvironment = environment,
  ) {
    this.codec = new CursorCodec(key)
  }
  private async now(): Promise<string> {
    const result = await this.pool.query(`SELECT ${timestampSql("clock_timestamp()")} AS now`)
    return result.rows[0].now
  }
  private record(row: QueryResultRow): CloudConsoleRecord {
    return {
      environment: this.environment,
      sourceId: this.descriptor.id,
      id: row.id,
      timestamp: row.timestamp,
      title: row.title,
      message: row.message,
      context: row.context,
      platform: row.platform,
      appVersion: row.app_version,
    }
  }
  async list(raw: CloudConsoleQuery) {
    const q = buildQuery(raw, await this.now(), this.environment, this.descriptor.id, this.codec)
    const values = [this.reportEnvironment, ...q.values.slice(1)]
    let where = q.where
    if (q.cursor) {
      values.push(q.cursor.time, q.cursor.id)
      where += ` AND (r.created_at, r.id) < ($${values.length - 1}::timestamptz, $${
        values.length
      }::bigint)`
    }
    values.push(q.limit + 1)
    const result = await this.pool.query(
      `SELECT ${columns} FROM cloud_console_error_reports r WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT $${values.length}`,
      values,
    )
    const items = result.rows.slice(0, q.limit).map((row) => this.record(row))
    const last = items.at(-1)
    const nextCursor =
      result.rows.length > q.limit && last
        ? this.codec.encode({
            version: 1,
            environment: this.environment,
            source: this.descriptor.id,
            hash: q.hash,
            asOf: q.asOf,
            time: last.timestamp,
            id: last.id,
          })
        : undefined
    return {
      items,
      nextCursor,
      asOf: q.asOf,
      fetchedAt: new Date().toISOString(),
      status: "complete" as const,
    }
  }
  async get(id: string): Promise<CloudConsoleErrorReportDetail | null> {
    const result = await this.pool.query(
      `SELECT ${columns}, r.detail, r.session_id, r.user_agent, r.report_environment FROM cloud_console_error_reports r WHERE r.report_environment = $1 AND r.id = $2::bigint`,
      [this.reportEnvironment, reportId(id)],
    )
    const row = result.rows[0]
    return row
      ? {
          ...this.record(row),
          kind: "error-report",
          detail: row.detail,
          metadata: {
            sessionId: row.session_id,
            userAgent: row.user_agent,
            reportEnvironment: row.report_environment,
          },
        }
      : null
  }
  async summarize(raw: CloudConsoleQuery) {
    const q = buildQuery(raw, await this.now(), this.environment, this.descriptor.id, this.codec)
    const result = await this.pool.query(
      `WITH filtered AS MATERIALIZED (SELECT r.created_at, r.context FROM cloud_console_error_reports r WHERE ${q.where})
      SELECT (SELECT count(*)::text FROM filtered) AS submissions,
      COALESCE((SELECT json_agg(d ORDER BY date) FROM (SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, count(*)::text AS submissions FROM filtered GROUP BY 1) d), '[]') AS daily,
      COALESCE((SELECT json_agg(c ORDER BY c.submissions::bigint DESC, c.context NULLS FIRST) FROM (SELECT context, count(*)::text AS submissions FROM filtered GROUP BY context ORDER BY count(*) DESC, context NULLS FIRST LIMIT 20) c), '[]') AS contexts`,
      [this.reportEnvironment, ...q.values.slice(1)],
    )
    return {
      environment: this.environment,
      sourceId: this.descriptor.id,
      ...result.rows[0],
      asOf: q.asOf,
      fetchedAt: new Date().toISOString(),
      status: "complete" as const,
    }
  }
}
