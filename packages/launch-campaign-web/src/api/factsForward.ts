/**
 * Campaign facts forwarder (ULT-776): copies the durable Postgres milestones — signups, grants,
 * earned tags, rewards, eligibility claims, invite visits/referrals/reservations, push receipts —
 * into the shared PostHog project as `campaign_*` events, so the ULT-451 queue-mechanics metrics
 * are answerable there.
 *
 * Postgres stays authoritative; PostHog holds a copy. Each stream keeps a (last_ts, last_id) cursor
 * in posthog_facts_cursor and runs in its own transaction: read the cursor, send one batch, and
 * advance the cursor only after PostHog accepts it. A failed stream keeps its cursor; the others
 * keep their progress. Every event carries a UUID derived from its stream and row id with a key
 * stored in this database, and the row's day-truncated timestamp. A batch sent again after a lost
 * response, a failure or an interrupted run is therefore the same events, and PostHog deduplicates
 * them (eventually: until its merge, a count over raw events can include both copies). The UUID is
 * an HMAC: without the key it matches no row, user or other event.
 *
 * Earlier exports carried no UUID, and nothing deduplicates against them. The first run of this
 * version records each existing cursor as its stream's floor; `--reset` rewinds to the floor, never
 * past it. `--include-legacy` also clears the floors, for a project that holds none of this
 * database's earlier copies.
 *
 * Every prop crosses a closed vocabulary — no handle, address, email, or invite code exists in any
 * query below. If fake-numbers seeding of signups ever ships, its rows MUST carry a flag this
 * module strips or labels; today no seeding exists and every row is organic.
 */
import { createHmac, randomBytes } from "node:crypto"
import { TRAFFIC_SOURCES } from "../../lib/traffic-source/constants"
import { REWARD_ACTION_TYPE_IDS } from "../../lib/rewards/constants"
import { CAMP } from "./campaignStatus"
import { dbAll, dbGet, dbRun, dbTransaction, type Db } from "./db"
import type { FactEvent, FactsSender } from "./posthog"

/** The lanes src/api/access.ts writes: operator grants and queue promotions. */
const GRANT_LANES = new Set(["grant", "queue"])
const SOURCES = new Set<string>(TRAFFIC_SOURCES)
const REWARD_TYPES = new Set<string>(REWARD_ACTION_TYPE_IDS)
const CAMPS = new Set<string>(Object.values(CAMP))

interface FactRow {
  id: string
  ts: unknown
  [key: string]: unknown
}

interface FactStream {
  name: string
  sql: string
  toEvent(row: FactRow): { event: string; properties: Record<string, string | boolean> }
}

/**
 * Full-table reads by design: the campaign's lifetime row counts are bounded (tens of thousands),
 * and sqlite/pg store mixed timestamp formats (better-auth ISO vs CURRENT_TIMESTAMP), so ordering
 * and cursor comparison happen in JS over normalized ISO strings rather than in dialect SQL.
 */
const STREAMS: FactStream[] = [
  {
    name: "signup",
    sql: `select "id", "created_at" as "ts", "signup_source" as "source",
            "referred_by_invite_code" as "ref" from "user"`,
    toEvent: (row) => ({
      event: "campaign_signup",
      properties: {
        source: typeof row.source === "string" && SOURCES.has(row.source) ? row.source : "direct",
        referred: row.ref !== null && row.ref !== undefined,
      },
    }),
  },
  {
    name: "access_granted",
    sql: `select "id", "access_granted_at" as "ts", "access_granted_lane" as "lane"
            from "user" where "access_granted_at" is not null`,
    toEvent: (row) => ({
      event: "campaign_access_granted",
      // Pre-lane grants have no lane; the prop is omitted rather than guessed.
      properties:
        typeof row.lane === "string" && GRANT_LANES.has(row.lane)
          ? ({ lane: row.lane } as Record<string, string>)
          : {},
    }),
  },
  {
    name: "tag_earned",
    sql: `select "id", "tag_earned_at" as "ts", "tag_earned_camp" as "camp"
            from "user" where "tag_earned_at" is not null`,
    toEvent: (row) => ({
      event: "campaign_tag_earned",
      properties:
        typeof row.camp === "string" && CAMPS.has(row.camp)
          ? ({ camp: row.camp } as Record<string, string>)
          : {},
    }),
  },
  {
    name: "reward",
    sql: `select "id", "created_at" as "ts", "type_id" as "type" from "reward_action"`,
    toEvent: (row) => ({
      event: "campaign_reward_awarded",
      properties:
        typeof row.type === "string" && REWARD_TYPES.has(row.type)
          ? ({ type: row.type } as Record<string, string>)
          : {},
    }),
  },
  {
    name: "eligibility",
    // awarded: whether the mapped reward exists for the claimer — the second wallet claiming the
    // same category verifies but awards nothing new.
    sql: `select ec."id", ec."created_at" as "ts", ec."category" as "category",
            (select count(*) from "reward_action" ra where ra."user_id" = ec."user_id"
              and ra."type_id" = case when ec."category" = 1
                then 'past-zkmoney-user' else 'aztec-token-sale-participant' end) as "awards"
          from "eligibility_claim" ec`,
    toEvent: (row) => ({
      event: "campaign_eligibility_claimed",
      properties: {
        category: Number(row.category) === 1 ? "past-zk-user" : "aztec-sale",
        awarded: Number(row.awards) > 0,
      },
    }),
  },
  {
    name: "invite_visited",
    sql: `select "id", "visited_at" as "ts" from "invite_link_visit"`,
    toEvent: () => ({ event: "campaign_invite_visited", properties: {} }),
  },
  {
    name: "invite_converted",
    sql: `select "id", "created_at" as "ts" from "invite_referral"`,
    toEvent: () => ({ event: "campaign_invite_converted", properties: {} }),
  },
  {
    name: "invite_reserved",
    sql: `select "id", "reserved_at" as "ts" from "invite_referral" where "reserved_at" is not null`,
    toEvent: () => ({ event: "campaign_invite_reserved", properties: {} }),
  },
  {
    name: "push_delivered",
    sql: `select "id", "delivered_at" as "ts" from "push_notification" where "delivered_at" is not null`,
    toEvent: () => ({ event: "campaign_push_delivered", properties: {} }),
  },
  {
    name: "push_clicked",
    sql: `select "id", "clicked_at" as "ts" from "push_notification" where "clicked_at" is not null`,
    toEvent: () => ({ event: "campaign_push_clicked", properties: {} }),
  },
]

function toIso(ts: unknown): string | null {
  if (ts instanceof Date) return ts.toISOString()
  if (typeof ts === "string") {
    const parsed = new Date(ts.includes("T") || ts.includes("Z") ? ts : `${ts.replace(" ", "T")}Z`)
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }
  return null
}

function dayTruncate(iso: string): string {
  return `${iso.slice(0, 10)}T00:00:00.000Z`
}

/**
 * The event UUID of one fact: an HMAC of the stream and row id under the database's key, laid out
 * as an RFC 9562 version 8 UUID. Stable across runs and resets; unlinkable without the key.
 */
export function factUuid(key: string, stream: string, id: string): string {
  const bytes = createHmac("sha256", key).update(`${stream}\n${id}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString("hex")
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-")
}

/**
 * Rows stamped within this long of the run wait for the next one. A row that commits after a
 * later-stamped row has been forwarded would otherwise sit behind the cursor and never be sent.
 */
export const SETTLE_MS = 10 * 60 * 1000

interface Cursor {
  last_ts: string
  last_id: string
  /** Null until the cursor is adopted: see posthog_facts_cursor in 0021_facts_identity.sql. */
  floor_ts: string | null
  floor_id: string | null
}

const START = { last_ts: "", last_id: "" }

/** Serializes forwarder transactions across replicas and overlapping runs; sqlite (dev/tests) is
 * single-process. */
async function locked<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return dbTransaction(db, async (tx) => {
    if (tx.kind === "postgres") await dbRun(tx, "select pg_advisory_xact_lock(727003)")
    return fn(tx)
  })
}

async function readCursor(db: Db, stream: string): Promise<Cursor | null> {
  return dbGet<Cursor>(
    db,
    `select "last_ts", "last_id", "floor_ts", "floor_id" from "posthog_facts_cursor"
     where "stream" = ?`,
    [stream],
  )
}

async function writeCursor(db: Db, stream: string, last_ts: string, last_id: string) {
  await dbRun(
    db,
    `insert into "posthog_facts_cursor" ("stream", "last_ts", "last_id", "floor_ts", "floor_id")
     values (?, ?, ?, '', '')
     on conflict ("stream") do update set "last_ts" = excluded."last_ts", "last_id" = excluded."last_id"`,
    [stream, last_ts, last_id],
  )
}

/** A cursor written before event UUIDs existed: everything up to it went out without one. */
const ADOPT = `update "posthog_facts_cursor" set "floor_ts" = "last_ts", "floor_id" = "last_id"
  where "floor_ts" is null`

async function factsKey(db: Db): Promise<string> {
  await dbRun(
    db,
    `insert into "posthog_facts_key" ("id", "secret") values (1, ?) on conflict ("id") do nothing`,
    [randomBytes(32).toString("hex")],
  )
  const row = await dbGet<{ secret: string }>(
    db,
    `select "secret" from "posthog_facts_key" where "id" = 1`,
  )
  if (!row) throw new Error("posthog_facts_key has no key")
  return row.secret
}

export interface ForwardOptions {
  /** Per-stream cap per run; the rest ships next run. */
  limit?: number
  /** Report what would ship without sending or writing anything. */
  dry?: boolean
  /** Rewind every stream to its floor and send the identified facts again. */
  reset?: boolean
  /** With `reset`: rewind past the floors too, resending the facts first sent without a UUID. */
  includeLegacy?: boolean
  /** Clock for the settle window; tests pin it. */
  now?: () => number
}

export interface ForwardSummary {
  sent: Record<string, number>
  dry: boolean
  /** Streams whose batch failed; their cursors did not move. */
  failed: string[]
}

/**
 * Some streams failed. The others advanced; `summary` says which is which, and the message names
 * each failed stream with its error, so an operator reading only the message sees the cause.
 */
export class FactsForwardError extends Error {
  readonly summary: ForwardSummary

  constructor(summary: ForwardSummary, reasons: Record<string, string>, cause: unknown) {
    const failed = summary.failed.map((stream) => `${stream} (${reasons[stream]})`)
    super(`facts forwarding failed for ${failed.join(", ")}`, { cause })
    this.name = "FactsForwardError"
    this.summary = summary
  }
}

const DEFAULT_LIMIT = 5000

export async function forwardFacts(
  db: Db,
  sender: FactsSender,
  options: ForwardOptions = {},
): Promise<ForwardSummary> {
  const limit = options.limit ?? DEFAULT_LIMIT
  const dry = options.dry === true
  const settled = new Date((options.now ?? Date.now)() - SETTLE_MS).toISOString()
  const summary: ForwardSummary = { sent: {}, dry, failed: [] }

  const key = dry
    ? ""
    : await locked(db, async (tx) => {
        await dbRun(tx, ADOPT)
        if (options.reset && options.includeLegacy) {
          await dbRun(
            tx,
            `update "posthog_facts_cursor"
             set "last_ts" = '', "last_id" = '', "floor_ts" = '', "floor_id" = ''`,
          )
        } else if (options.reset) {
          await dbRun(
            tx,
            `update "posthog_facts_cursor" set "last_ts" = "floor_ts", "last_id" = "floor_id"`,
          )
        }
        return factsKey(tx)
      })

  /** Where the stream resumes. A dry run reads the adoption and rewind a real one would write. */
  const resumeFrom = (cursor: Cursor | null): { last_ts: string; last_id: string } => {
    if (!cursor) return START
    if (!(dry && options.reset)) return cursor
    if (options.includeLegacy) return START
    return cursor.floor_ts === null
      ? cursor
      : { last_ts: cursor.floor_ts, last_id: cursor.floor_id ?? "" }
  }

  let firstError: unknown
  const reasons: Record<string, string> = {}
  for (const stream of STREAMS) {
    try {
      summary.sent[stream.name] = await locked(db, async (tx) => {
        const from = resumeFrom(await readCursor(tx, stream.name))
        const rows = (await dbAll<FactRow>(tx, stream.sql)) ?? []
        const pending = rows
          .map((row) => ({ row, iso: toIso(row.ts) }))
          .filter((r): r is { row: FactRow; iso: string } => r.iso !== null && r.iso <= settled)
          .sort((a, b) =>
            a.iso === b.iso ? (a.row.id < b.row.id ? -1 : 1) : a.iso < b.iso ? -1 : 1,
          )
          .filter(
            ({ row, iso }) =>
              iso > from.last_ts || (iso === from.last_ts && String(row.id) > from.last_id),
          )
          .slice(0, limit)
        if (pending.length === 0 || dry) return pending.length

        const events: FactEvent[] = pending.map(({ row, iso }) => ({
          ...stream.toEvent(row),
          uuid: factUuid(key, stream.name, String(row.id)),
          timestamp: dayTruncate(iso),
        }))
        await sender(events)
        const last = pending[pending.length - 1]
        await writeCursor(tx, stream.name, last.iso, String(last.row.id))
        return pending.length
      })
    } catch (error) {
      firstError ??= error
      reasons[stream.name] = error instanceof Error ? error.message : String(error)
      summary.sent[stream.name] = 0
      summary.failed.push(stream.name)
    }
  }
  if (summary.failed.length > 0) throw new FactsForwardError(summary, reasons, firstError)
  return summary
}

export function parseFactsArgs(argv: string[]): ForwardOptions {
  const options: ForwardOptions = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--reset") options.reset = true
    else if (arg === "--include-legacy") options.includeLegacy = true
    else if (arg === "--dry") options.dry = true
    else if (arg === "--limit") {
      const value = Number(argv[++i])
      if (!Number.isInteger(value) || value <= 0)
        throw new Error("--limit expects a positive integer")
      options.limit = value
    } else throw new Error(`unknown argument: ${arg}`)
  }
  if (options.includeLegacy && !options.reset) throw new Error("--include-legacy needs --reset")
  return options
}

export async function runFactsForward(
  db: Db,
  argv: string[],
  sender: FactsSender | null,
): Promise<string> {
  const options = parseFactsArgs(argv)
  if (!sender)
    return "No PostHog key for this metrics environment — forwarding is off, nothing sent."
  const report = (summary: ForwardSummary) => {
    const lines = Object.entries(summary.sent).map(
      ([stream, n]) => `${stream}: ${n}${summary.failed.includes(stream) ? " (failed)" : ""}`,
    )
    return `${summary.dry ? "would forward" : "forwarded"}\n${lines.join("\n")}`
  }
  try {
    return report(await forwardFacts(db, sender, options))
  } catch (error) {
    if (!(error instanceof FactsForwardError)) throw error
    // The CLI and the Lambda error path show only the message: keep the per-stream counts in it.
    throw new Error(`${error.message}\n${report(error.summary)}`, { cause: error })
  }
}
