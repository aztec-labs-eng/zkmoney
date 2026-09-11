import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import type { CloudConsoleQuery } from "@obsidion/core/types"
import { CLOUD_CONSOLE_LIMITS as limits } from "@obsidion/core/constants"
import { ConsoleError } from "./types.js"

const DAY = 86_400_000
const fields = [
  "from",
  "to",
  "platform",
  "appVersion",
  "context",
  "reportId",
  "search",
  "limit",
  "cursor",
  "asOf",
]
export const timestampSql = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

export function timestamp(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(value)
  ) {
    throw new ConsoleError("invalid_query")
  }
  const parsed = new Date(value)
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 19) !== value.slice(0, 19)
  ) {
    throw new ConsoleError("invalid_query")
  }
  return value.slice(0, 19) + "." + (value.split(".")[1]?.slice(0, -1) ?? "").padEnd(6, "0") + "Z"
}

export function reportId(id: unknown): string {
  if (
    typeof id !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(id) ||
    BigInt(id) > 9223372036854775807n
  ) {
    throw new ConsoleError("invalid_query")
  }
  return id
}

export type Cursor = {
  version: 1
  environment: string
  source: string
  hash: string
  asOf: string
  time: string
  id: string
}

export class CursorCodec {
  constructor(private readonly key: Buffer) {
    if (key.length < 32) throw new Error("Cursor key must have at least 32 bytes")
  }
  encode(cursor: Cursor): string {
    const payload = Buffer.from(JSON.stringify(cursor)).toString("base64url")
    return payload + "." + createHmac("sha256", this.key).update(payload).digest("base64url")
  }
  decode(value: unknown): Cursor {
    try {
      if (typeof value !== "string" || value.length > 2048 || !/^[\w-]+\.[\w-]+$/.test(value))
        throw 0
      const [payload, signature] = value.split(".")
      const expected = createHmac("sha256", this.key).update(payload).digest()
      const actual = Buffer.from(signature, "base64url")
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw 0
      const result = JSON.parse(Buffer.from(payload, "base64url").toString()) as Cursor
      if (
        result.version !== 1 ||
        typeof result.hash !== "string" ||
        typeof result.environment !== "string" ||
        typeof result.source !== "string"
      )
        throw 0
      timestamp(result.asOf)
      timestamp(result.time)
      reportId(result.id)
      return result
    } catch {
      throw new ConsoleError("invalid_cursor")
    }
  }
}

export function buildQuery(
  raw: CloudConsoleQuery,
  now: string,
  environment: string,
  source: string,
  codec: CursorCodec,
) {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => !fields.includes(key))
  )
    throw new ConsoleError("invalid_query")
  const cursor = raw.cursor === undefined ? undefined : codec.decode(raw.cursor)
  const asOf = timestamp(raw.asOf ?? cursor?.asOf ?? now)
  if (asOf > timestamp(now)) throw new ConsoleError("invalid_query")
  if (cursor && cursor.asOf !== asOf) throw new ConsoleError("invalid_cursor")
  const from = timestamp(
    raw.from ?? new Date(new Date(asOf).getTime() - limits.defaultDays * DAY).toISOString(),
  )
  const to = timestamp(raw.to ?? asOf)
  if (from >= to || new Date(to).getTime() - new Date(from).getTime() > limits.retentionDays * DAY)
    throw new ConsoleError("invalid_query")
  const limit = raw.limit ?? limits.defaultPageSize
  if (!Number.isInteger(limit) || limit < 1 || limit > limits.maxPageSize)
    throw new ConsoleError("invalid_query")
  const filters: Record<string, string> = { from, to }
  for (const key of ["platform", "appVersion", "context", "reportId", "search"] as const) {
    const value = raw[key]
    if (value === undefined) continue
    if (
      typeof value !== "string" ||
      !value.length ||
      value.length > (key === "search" ? 1000 : 512) ||
      value.includes("\0")
    )
      throw new ConsoleError("invalid_query")
    if (key === "search" && [...value].length < limits.minSearchCharacters)
      throw new ConsoleError("invalid_query")
    filters[key] = key === "reportId" ? reportId(value) : value
  }
  const hash = createHash("sha256").update(JSON.stringify(filters)).digest("base64url")
  if (
    cursor &&
    (cursor.hash !== hash || cursor.environment !== environment || cursor.source !== source)
  )
    throw new ConsoleError("invalid_cursor")
  const values: unknown[] = [environment, from, to, asOf]
  // Columns are qualified with the `r` alias every consumer gives the view.
  const parts = [
    "r.report_environment = $1",
    "r.created_at >= $2::timestamptz",
    "r.created_at < $3::timestamptz",
    "r.created_at <= $4::timestamptz",
  ]
  for (const [key, column] of [
    ["platform", "platform"],
    ["appVersion", "app_version"],
    ["context", "context"],
    ["reportId", "id"],
  ]) {
    if (filters[key] !== undefined) {
      values.push(filters[key])
      parts.push(`r.${column} = $${values.length}`)
    }
  }
  if (filters.search) {
    values.push("%" + filters.search.replace(/[\\%_]/g, "\\$&") + "%")
    parts.push(
      `(r.title ILIKE $${values.length} ESCAPE '\\' OR r.message ILIKE $${values.length} ESCAPE '\\')`,
    )
  }
  return { asOf, hash, limit, cursor, values, where: parts.join(" AND ") }
}
