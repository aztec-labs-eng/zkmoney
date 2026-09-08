import { parseArgs } from "node:util"
import { dbAll, dbRun, dbTransaction, placeholders, type Db } from "./db"
import { normalizeHandle } from "./push"
import { SCORED_CTE } from "./rewards"

const QUEUE_CTE = `${SCORED_CTE}, queue as (
    select "id", "handle", "points", "created_at",
           row_number() over (order by "score", "created_at", "id") as "position"
    from scored where "access_granted_at" is null
)`

const PAGE_SIZE = 50
const USAGE = "usage: list [--page N] | grant (--next N | --handles a,b,c) [--apply]"

export type GrantSelector = { next: number } | { handles: string[] }

export type AccessCommand =
  | { command: "list"; page: number }
  | { command: "grant"; selector: GrantSelector; apply: boolean }

export interface QueueEntry {
  position: number
  handle: string | null
  points: number
  signedUpAt: string
}

export interface QueuePage {
  total: number
  page: number
  pageSize: number
  entries: QueueEntry[]
}

export interface GrantTarget {
  id: string
  handle: string | null
}

export interface GrantResult {
  applied: boolean
  granted: GrantTarget[]
  alreadyGranted: GrantTarget[]
}

export type AccessResult = ({ command: "list" } & QueuePage) | ({ command: "grant" } & GrantResult)

interface QueueRow {
  position: number | string
  handle: string | null
  points: number
  signedUpAt: string | Date
}

export async function listQueue(db: Db, page: number): Promise<QueuePage> {
  const rows = await dbAll<QueueRow>(
    db,
    `with ${QUEUE_CTE}
     select "position", "handle", "points", "created_at" as "signedUpAt"
     from queue order by "position" limit ? offset ?`,
    [PAGE_SIZE, (page - 1) * PAGE_SIZE],
  )
  const [count] = await dbAll<{ n: number | string }>(
    db,
    `select count(*) as "n" from "user" where "access_granted_at" is null`,
  )
  return {
    total: Number(count.n),
    page,
    pageSize: PAGE_SIZE,
    entries: rows.map((row) => ({
      ...row,
      position: Number(row.position),
      signedUpAt: new Date(row.signedUpAt).toISOString(),
    })),
  }
}

export async function grantAccess(
  db: Db,
  selector: GrantSelector,
  options: { apply: boolean },
): Promise<GrantResult> {
  return dbTransaction(db, async (tx) => {
    if (tx.kind === "postgres") await dbRun(tx, "select pg_advisory_xact_lock(727002)")
    const { pending, alreadyGranted } =
      "next" in selector
        ? { pending: await nextInQueue(tx, selector.next), alreadyGranted: [] }
        : await byHandles(tx, selector.handles)
    // Lane: queue-front promotions vs operator picks — the deposit lane is stamped by no one yet
    // (the wallet's funded registration never writes back here).
    if (options.apply) await stamp(tx, pending, "next" in selector ? "queue" : "grant")
    return { applied: options.apply, granted: pending, alreadyGranted }
  })
}

function nextInQueue(tx: Db, next: number): Promise<GrantTarget[]> {
  return dbAll<GrantTarget>(
    tx,
    `with ${QUEUE_CTE} select "id", "handle" from queue order by "position" limit ?`,
    [next],
  )
}

async function byHandles(
  tx: Db,
  handles: string[],
): Promise<{ pending: GrantTarget[]; alreadyGranted: GrantTarget[] }> {
  const wanted = [...new Set(handles.map(normalizeHandle))]
  const rows = await dbAll<{ id: string; handle: string; grantedAt: unknown }>(
    tx,
    `select "id", "handle", "access_granted_at" as "grantedAt" from "user"
     where lower("handle") in (${placeholders(wanted)})`,
    wanted,
  )
  const users = wanted.map((handle) => {
    const matches = rows.filter((row) => row.handle.toLowerCase() === handle)
    if (matches.length !== 1) throw new Error(`${handle}: ${matches.length} users match`)
    return matches[0]
  })
  const target = ({ id, handle }: GrantTarget): GrantTarget => ({ id, handle })
  return {
    pending: users.filter((user) => user.grantedAt === null).map(target),
    alreadyGranted: users.filter((user) => user.grantedAt !== null).map(target),
  }
}

async function stamp(tx: Db, targets: GrantTarget[], lane: "grant" | "queue"): Promise<void> {
  if (targets.length === 0) return
  const ids = targets.map((target) => target.id)
  const changes = await dbRun(
    tx,
    `update "user" set "access_granted_at" = ?, "access_granted_lane" = ?
     where "id" in (${placeholders(ids)}) and "access_granted_at" is null`,
    [new Date().toISOString(), lane, ...ids],
  )
  if (changes !== ids.length) throw new Error(`updated ${changes} of ${ids.length} rows`)
}

/**
 * Grants or revokes access for ONE user, ignoring queue order. Exists for the local dev panel's
 * off-waitlist toggle: the wallet reads admission from the database (POST /api/admission/verify),
 * so simulating it client-side alone would never let the user in.
 */
export async function setAccessGranted(db: Db, userId: string, granted: boolean): Promise<void> {
  await dbRun(
    db,
    `update "user" set "access_granted_at" = ?, "access_granted_lane" = ? where "id" = ?`,
    [granted ? new Date().toISOString() : null, granted ? "grant" : null, userId],
  )
}

export async function runAccess(db: Db, argv: string[]): Promise<string> {
  return formatAccessResult(await runAccessCommand(db, parseAccessArgs(argv)))
}

async function runAccessCommand(db: Db, command: AccessCommand): Promise<AccessResult> {
  switch (command.command) {
    case "list":
      return { command: "list", ...(await listQueue(db, command.page)) }
    case "grant":
      return {
        command: "grant",
        ...(await grantAccess(db, command.selector, { apply: command.apply })),
      }
    default:
      return command satisfies never
  }
}

export function parseAccessArgs(argv: string[]): AccessCommand {
  const [command, ...rest] = argv
  if (command === "list") {
    const { values } = parseArgs({
      args: rest,
      options: { page: { type: "string", default: "1" } },
    })
    return { command, page: positiveInt(values.page) }
  }
  if (command === "grant") {
    const { values } = parseArgs({
      args: rest,
      options: {
        next: { type: "string" },
        handles: { type: "string" },
        apply: { type: "boolean", default: false },
      },
    })
    return { command, selector: parseSelector(values.next, values.handles), apply: values.apply }
  }
  throw new Error(USAGE)
}

function parseSelector(next: string | undefined, handles: string | undefined): GrantSelector {
  const list = (handles ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean)
  if (next !== undefined && list.length === 0) return { next: positiveInt(next) }
  if (next === undefined && list.length > 0) return { handles: list }
  throw new Error(USAGE)
}

function positiveInt(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new Error(USAGE)
  return Number(value)
}

export function formatAccessResult(result: AccessResult): string {
  switch (result.command) {
    case "list":
      return formatQueue(result)
    case "grant":
      return formatGrant(result)
    default:
      return result satisfies never
  }
}

function formatQueue(queue: QueuePage): string {
  const pages = Math.max(1, Math.ceil(queue.total / queue.pageSize))
  const rows = queue.entries.map(
    (e) =>
      `${String(e.position).padStart(5)}  ${(e.handle ?? "-").padEnd(16)}  ` +
      `${String(e.points).padStart(6)}  ${e.signedUpAt.slice(0, 10)}`,
  )
  return [`queued ${queue.total}, page ${queue.page}/${pages}`, ...rows].join("\n")
}

function formatGrant(result: GrantResult): string {
  const label = (user: GrantTarget) => user.handle ?? user.id
  const count = `${result.granted.length} user${result.granted.length === 1 ? "" : "s"}`
  const lines = [
    result.applied ? `granted ${count}` : `would grant ${count} (re-run with --apply)`,
    ...result.granted.map((user) => `  ${label(user)}`),
  ]
  if (result.alreadyGranted.length > 0) {
    lines.push(`already granted: ${result.alreadyGranted.map(label).join(", ")}`)
  }
  const handles = result.granted.flatMap((user) => user.handle ?? [])
  if (result.applied && handles.length > 0) lines.push(`handles: ${handles.join(",")}`)
  return lines.join("\n")
}
