/**
 * Campaign facts forwarder (ULT-776): copies the durable Postgres milestones — signups, grants,
 * rewards, eligibility claims, invite visits/referrals/reservations, push receipts — into the
 * shared PostHog project as `campaign_*` events, so the ULT-451 queue-mechanics metrics are
 * answerable there.
 *
 * Postgres stays authoritative; PostHog is a disposable copy (`--reset` drops the cursors and
 * rebuilds it from scratch). Each stream keeps a (last_ts, last_id) cursor in
 * posthog_facts_cursor, advanced only after its batch is accepted, so re-runs never double-count
 * (a crash between send and advance re-sends at most one batch). Timestamps are day-truncated
 * and every prop crosses a closed vocabulary — no handle, address, email, or invite code exists
 * in any query below. If fake-numbers seeding of signups ever ships, its rows MUST carry a flag
 * this module strips or labels; today no seeding exists and every row is organic.
 */
import { TRAFFIC_SOURCES } from "../../lib/traffic-source/constants"
import { REWARD_ACTION_TYPE_IDS } from "../../lib/rewards/constants"
import { dbAll, dbRun, dbTransaction, type Db } from "./db"
import type { FactEvent, FactsSender } from "./posthog"

const GRANT_LANES = new Set(["grant", "queue", "deposit"])
const SOURCES = new Set<string>(TRAFFIC_SOURCES)
const REWARD_TYPES = new Set<string>(REWARD_ACTION_TYPE_IDS)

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

interface Cursor {
  last_ts: string
  last_id: string
}

async function readCursor(db: Db, stream: string): Promise<Cursor> {
  const rows = await dbAll<Cursor>(
    db,
    `select "last_ts", "last_id" from "posthog_facts_cursor" where "stream" = ?`,
    [stream],
  )
  return rows[0] ?? { last_ts: "", last_id: "" }
}

async function writeCursor(db: Db, stream: string, cursor: Cursor): Promise<void> {
  await dbRun(
    db,
    `insert into "posthog_facts_cursor" ("stream", "last_ts", "last_id") values (?, ?, ?)
     on conflict ("stream") do update set "last_ts" = excluded."last_ts", "last_id" = excluded."last_id"`,
    [stream, cursor.last_ts, cursor.last_id],
  )
}

export interface ForwardOptions {
  /** Per-stream cap per run; the rest ships next run. */
  limit?: number
  /** Report what would ship without sending or advancing cursors. */
  dry?: boolean
  /** Drop every cursor first: rebuild the PostHog copy from scratch. */
  reset?: boolean
}

export interface ForwardSummary {
  sent: Record<string, number>
  dry: boolean
}

const DEFAULT_LIMIT = 5000

export async function forwardFacts(
  db: Db,
  sender: FactsSender,
  options: ForwardOptions = {},
): Promise<ForwardSummary> {
  const limit = options.limit ?? DEFAULT_LIMIT
  const summary: ForwardSummary = { sent: {}, dry: options.dry === true }
  // Single owner across replicas; sqlite (dev/tests) is single-process anyway.
  await dbTransaction(db, async (tx) => {
    if (tx.kind === "postgres") await dbRun(tx, "select pg_advisory_xact_lock(727003)")
    if (options.reset && !options.dry) await dbRun(tx, `delete from "posthog_facts_cursor"`)

    for (const stream of STREAMS) {
      const cursor = options.reset
        ? { last_ts: "", last_id: "" }
        : await readCursor(tx, stream.name)
      const rows = (await dbAll<FactRow>(tx, stream.sql)) ?? []
      const pending = rows
        .map((row) => ({ row, iso: toIso(row.ts) }))
        .filter((r): r is { row: FactRow; iso: string } => r.iso !== null)
        .sort((a, b) => (a.iso === b.iso ? (a.row.id < b.row.id ? -1 : 1) : a.iso < b.iso ? -1 : 1))
        .filter(
          ({ row, iso }) =>
            iso > cursor.last_ts || (iso === cursor.last_ts && String(row.id) > cursor.last_id),
        )
        .slice(0, limit)

      summary.sent[stream.name] = pending.length
      if (pending.length === 0 || options.dry) continue

      const events: FactEvent[] = pending.map(({ row, iso }) => ({
        ...stream.toEvent(row),
        timestamp: dayTruncate(iso),
      }))
      await sender(events)
      const last = pending[pending.length - 1]
      await writeCursor(tx, stream.name, { last_ts: last.iso, last_id: String(last.row.id) })
    }
  })
  return summary
}

export function parseFactsArgs(argv: string[]): ForwardOptions {
  const options: ForwardOptions = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--reset") options.reset = true
    else if (arg === "--dry") options.dry = true
    else if (arg === "--limit") {
      const value = Number(argv[++i])
      if (!Number.isInteger(value) || value <= 0)
        throw new Error("--limit expects a positive integer")
      options.limit = value
    } else throw new Error(`unknown argument: ${arg}`)
  }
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
  const summary = await forwardFacts(db, sender, options)
  const lines = Object.entries(summary.sent).map(([stream, n]) => `${stream}: ${n}`)
  return `${summary.dry ? "would forward" : "forwarded"}\n${lines.join("\n")}`
}
