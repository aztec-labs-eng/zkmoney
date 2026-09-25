/**
 * Reminder emails (ULT-1048): a confirmation the moment reminders are turned on from the CLAIM TAG
 * pill, and one reminder 24 hours before the reservation lapses. Pure domain module — the mail
 * sender, the telemetry capture, and the site URL are injected; the concrete ones are wired in
 * auth.ts (createServerContext) and reminder-sweep.ts.
 *
 * Every send is a row in the reminder_email ledger, unique per (user, type, reservation deadline).
 * A row is a lease while its send is in flight (claimed_at set, sent_at null) and a receipt once
 * the provider accepted the mail (sent_at set). A lease older than DELIVERY_LEASE_MS is presumed
 * interrupted — the function timed out mid-send — and is claimed again by the next sweep, so a
 * reminder is never lost. A refused send keeps a lease that runs out RETRY_BACKOFF_MS later, and
 * the sweep serves the sends tried longest ago first, so failures that keep failing cannot crowd
 * out the rest. The confirmation rides the same ledger: one that could not be sent at opt-in stays
 * pending and the sweep delivers it.
 * A tag whose claim the wallet reported (user.tag_claimed_at) is never reminded.
 */

import { randomBytes, randomUUID } from "node:crypto"
import { REMINDER_UTM_MEDIUM } from "../../lib/traffic-source/constants"
import { dbAll, dbGet, dbRun, type Db } from "./db"
import type { EmailSender } from "./email"
import type { EventCapture } from "./posthog"

export type ReminderEmailType = "confirmation" | "expiry_24h"

/** How long before the reservation deadline the reminder goes out. */
export const EXPIRY_REMINDER_LEAD_MS = 24 * 3_600_000

/** A delivery lease older than this is presumed interrupted and is claimed again. */
export const DELIVERY_LEASE_MS = 2 * 60_000

/** How long a send the provider refused waits before the sweep tries it again. */
export const RETRY_BACKOFF_MS = 15 * 60_000

export interface ReminderDeps {
  /** null = email unconfigured; reminders still enable, nothing is sent. */
  mailer: EmailSender | null
  /** Server-side telemetry (reminder_email_sent); null = PostHog unconfigured. */
  events: EventCapture | null
  /** Origin the claim CTA and the unsubscribe link point at. */
  siteUrl: string
}

/** The emails' primary CTA: the campaign's sign-in page naming the reserved tag, so a browser
 * without the session signs in and lands on the reservation, with the UTMs the traffic-source
 * pipeline attributes clicks by. */
export function claimCtaUrl(siteUrl: string, tag: string): string {
  return `${siteUrl.replace(/\/$/, "")}/?claim=${encodeURIComponent(tag)}&utm_source=email&utm_medium=${REMINDER_UTM_MEDIUM}&utm_campaign=reserve-claim`
}

export function unsubscribeUrl(siteUrl: string, token: string): string {
  return `${siteUrl.replace(/\/$/, "")}/api/reminders/unsubscribe?token=${encodeURIComponent(token)}`
}

/** Where the unsubscribe page sends someone who wants reminders back: the signed-in dashboard,
 * which opens the notifications sheet on this flag. */
export function remindersOnUrl(siteUrl: string): string {
  return `${siteUrl.replace(/\/$/, "")}/?reminders=on`
}

export interface ExpiryParts {
  date: string
  time: string
  zone: string
}

/** "September 28, 2026" / "14:05" / "PDT" in the user's zone; an unknown or absent zone reads UTC. */
export function formatExpiry(expiryAt: Date, timezone: string | null): ExpiryParts {
  const render = (timeZone: string) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    }).formatToParts(expiryAt)
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? ""
    return {
      date: `${get("month")} ${get("day")}, ${get("year")}`,
      time: `${get("hour")}:${get("minute")}`,
      zone: get("timeZoneName"),
    }
  }
  if (timezone) {
    try {
      return render(timezone)
    } catch {
      // Unknown zone string from the client; UTC below.
    }
  }
  const utc = render("UTC")
  return { ...utc, zone: "UTC" }
}

interface EmailCopy {
  subject: string
  paragraphs: string[]
}

/** Copy is pinned to the ULT-1048 strings; campaign vocabulary ("tag", "Sign in", no waitlist). */
function reminderCopy(type: ReminderEmailType, tag: string, expiry: ExpiryParts): EmailCopy {
  const when = `${expiry.date} at ${expiry.time} ${expiry.zone}`
  if (type === "confirmation") {
    return {
      subject: `Reminders on for @${tag}`,
      paragraphs: [
        `Your reminders for @${tag} are on. We'll email you one day before your reservation ends so you don't lose the tag you picked.`,
        `Your tag is reserved until ${when}. If you'd rather not wait, you can claim it now and make it yours.`,
      ],
    }
  }
  return {
    subject: `@${tag} expires tomorrow`,
    paragraphs: [
      `Your reservation for @${tag} ends on ${when}. After that, the tag goes back to the pool and anyone can take it.`,
      `Claiming takes about a minute. Sign in, pick how you want to claim, and the tag is yours.`,
    ],
  }
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  )

export interface RenderedReminderEmail {
  subject: string
  text: string
  html: string
  headers: Record<string, string>
}

export function renderReminderEmail(args: {
  type: ReminderEmailType
  tag: string
  expiryAt: Date
  timezone: string | null
  siteUrl: string
  unsubscribeToken: string
}): RenderedReminderEmail {
  const { subject, paragraphs } = reminderCopy(
    args.type,
    args.tag,
    formatExpiry(args.expiryAt, args.timezone),
  )
  const cta = claimCtaUrl(args.siteUrl, args.tag)
  const optOut = unsubscribeUrl(args.siteUrl, args.unsubscribeToken)

  const text = [
    ...paragraphs,
    `Claim @${args.tag}: ${cta}`,
    `You're receiving this because you asked for reminders on zk.money. Turn off reminders: ${optOut}`,
  ].join("\n\n")

  const html = `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px;background:#111114;color:#fdfdfd;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5">
${paragraphs.map((p) => `<p style="margin:0 0 16px">${escapeHtml(p)}</p>`).join("\n")}
<p style="margin:24px 0"><a href="${escapeHtml(cta)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:#fdfdfd;color:#111114;font-weight:600;text-decoration:none">Claim @${escapeHtml(args.tag)}</a></p>
<p style="margin:24px 0 0;font-size:13px;color:#9a9aa2">You&rsquo;re receiving this because you asked for reminders on <a href="${escapeHtml(args.siteUrl)}" style="color:#9a9aa2">zk.money</a>. <a href="${escapeHtml(optOut)}" style="color:#9a9aa2">Turn off reminders</a></p>
</body>
</html>
`
  return {
    subject,
    text,
    html,
    // RFC 8058 one-click: the POST form of the unsubscribe route flips the same token.
    headers: {
      "List-Unsubscribe": `<${optOut}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  }
}

interface ReminderUserRow {
  id: string
  email: string | null
  handle: string | null
  endsAt: string | Date | null
  optedInAt: string | Date | null
  unsubscribedAt: string | Date | null
  claimedAt: string | Date | null
  timezone: string | null
  token: string | null
}

const SELECT_REMINDER_USER = `select "id", "email", "handle",
  "reservation_ends_at" as "endsAt",
  "reminder_opted_in_at" as "optedInAt",
  "reminder_unsubscribed_at" as "unsubscribedAt",
  "tag_claimed_at" as "claimedAt",
  "reminder_timezone" as "timezone",
  "reminder_unsubscribe_token" as "token"
from "user"`

const iso = (value: string | Date) => new Date(value).toISOString()

function newUnsubscribeToken(): string {
  return randomBytes(24).toString("base64url")
}

/** Zone strings come straight from the browser; only a renderable one is stored. */
function validTimezone(timezone: string | null): string | null {
  if (!timezone || timezone.length > 64) return null
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone })
    return timezone
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// The send ledger: lease, receipt, release.
// ---------------------------------------------------------------------------

interface DeliveryKey {
  userId: string
  type: ReminderEmailType
  expiryAt: string | Date
}

/** Takes the lease on one send: a new row, or a pending row whose lease has run out. False means
 * the send is done or another sweep holds it. */
async function claimDelivery(db: Db, key: DeliveryKey, now: Date): Promise<boolean> {
  const inserted = await dbRun(
    db,
    `insert into "reminder_email" ("id", "user_id", "type", "expiry_at", "claimed_at", "sent_at")
     values (?, ?, ?, ?, ?, null)
     on conflict ("user_id", "type", "expiry_at") do nothing`,
    [randomUUID(), key.userId, key.type, iso(key.expiryAt), now.toISOString()],
  )
  if (inserted > 0) return true
  const staleBefore = new Date(now.getTime() - DELIVERY_LEASE_MS).toISOString()
  const reclaimed = await dbRun(
    db,
    `update "reminder_email" set "claimed_at" = ?
     where "user_id" = ? and "type" = ? and "expiry_at" = ? and "sent_at" is null and "claimed_at" <= ?`,
    [now.toISOString(), key.userId, key.type, iso(key.expiryAt), staleBefore],
  )
  return reclaimed > 0
}

async function markDelivered(db: Db, key: DeliveryKey, now: Date): Promise<void> {
  await dbRun(
    db,
    `update "reminder_email" set "sent_at" = ? where "user_id" = ? and "type" = ? and "expiry_at" = ?`,
    [now.toISOString(), key.userId, key.type, iso(key.expiryAt)],
  )
}

/** A send the provider refused: keep the row so the sweep retries, under a lease that runs out
 * RETRY_BACKOFF_MS from now. */
async function releaseDelivery(db: Db, key: DeliveryKey, now: Date): Promise<void> {
  const retryAt = now.getTime() + RETRY_BACKOFF_MS
  await dbRun(
    db,
    `update "reminder_email" set "claimed_at" = ?
     where "user_id" = ? and "type" = ? and "expiry_at" = ? and "sent_at" is null`,
    [new Date(retryAt - DELIVERY_LEASE_MS).toISOString(), key.userId, key.type, iso(key.expiryAt)],
  )
}

/** A send that is no longer owed (the user opted out or claimed meanwhile): nothing to retry. */
async function dropDelivery(db: Db, key: DeliveryKey): Promise<void> {
  await dbRun(
    db,
    `delete from "reminder_email" where "user_id" = ? and "type" = ? and "expiry_at" = ? and "sent_at" is null`,
    [key.userId, key.type, iso(key.expiryAt)],
  )
}

/** Awaited so a Lambda invocation does not resolve with the capture still in flight; a failed
 * capture is logged, never propagated — the email went out. */
async function captureSent(
  deps: ReminderDeps,
  type: ReminderEmailType,
  tag: string,
  expiryAt: string | Date,
): Promise<void> {
  if (!deps.events) return
  try {
    await deps.events([
      { event: "reminder_email_sent", properties: { type, tag, expiry_at: iso(expiryAt) } },
    ])
  } catch (error) {
    console.error("[reminders] telemetry capture failed:", error)
  }
}

interface DeliveryJob extends DeliveryKey {
  tag: string
  email: string
  timezone: string | null
  token: string
}

function inExpiryWindow(endsAt: string | Date, now: Date): boolean {
  const ends = new Date(endsAt).getTime()
  return ends > now.getTime() && ends - EXPIRY_REMINDER_LEAD_MS <= now.getTime()
}

/** Re-reads the recipient under the lease: a user who opted out, claimed, or re-reserved since the
 * sweep listed them, or whose reservation has lapsed, gets nothing. */
async function loadDeliveryJob(db: Db, key: DeliveryKey, now: Date): Promise<DeliveryJob | null> {
  const user = await dbGet<ReminderUserRow>(db, `${SELECT_REMINDER_USER} where "id" = ?`, [
    key.userId,
  ])
  if (!user?.optedInAt || user.unsubscribedAt || !user.email || !user.handle || !user.endsAt) {
    return null
  }
  if (!user.token || iso(user.endsAt) !== iso(key.expiryAt)) return null
  if (key.type === "expiry_24h" && (user.claimedAt || !inExpiryWindow(user.endsAt, now))) return null
  if (key.type === "confirmation" && new Date(user.endsAt).getTime() <= now.getTime()) return null
  return {
    ...key,
    tag: user.handle,
    email: user.email,
    timezone: user.timezone,
    token: user.token,
  }
}

/** One leased send end to end: mail, receipt or release, telemetry. */
async function deliver(
  db: Db,
  deps: ReminderDeps,
  mailer: EmailSender,
  job: DeliveryJob,
  now: Date,
): Promise<boolean> {
  const email = renderReminderEmail({
    type: job.type,
    tag: job.tag,
    expiryAt: new Date(job.expiryAt),
    timezone: job.timezone,
    siteUrl: deps.siteUrl,
    unsubscribeToken: job.token,
  })
  const sent = await mailer.send({ to: job.email, ...email })
  if (!sent) {
    await releaseDelivery(db, job, now)
    return false
  }
  await markDelivered(db, job, now)
  await captureSent(deps, job.type, job.tag, job.expiryAt)
  return true
}

// ---------------------------------------------------------------------------
// Opting in and out.
// ---------------------------------------------------------------------------

export type EnableRemindersResult =
  | { kind: "enabled"; confirmationSent: boolean }
  | { kind: "already-on" }
  | { kind: "no-email" }
  | { kind: "no-reservation" }

/**
 * Turns reminder emails on for the signed-in user and sends the confirmation. The off-to-on
 * transition is one conditional update, so of two concurrent requests exactly one wins it and
 * sends; the loser, like any repeat while on, only refreshes the stored timezone. The unsubscribe
 * token is minted once and kept across re-enables, so every email ever sent keeps a working link.
 * The opt-in stands even when the confirmation send fails: the send stays pending in the ledger
 * and the sweep delivers it once the provider recovers.
 */
export async function enableReminders(
  db: Db,
  deps: ReminderDeps,
  userId: string,
  timezone: string | null,
): Promise<EnableRemindersResult> {
  const user = await dbGet<ReminderUserRow>(db, `${SELECT_REMINDER_USER} where "id" = ?`, [userId])
  if (!user?.handle || !user.endsAt) return { kind: "no-reservation" }
  if (!user.email) return { kind: "no-email" }

  const zone = validTimezone(timezone) ?? user.timezone
  const now = new Date()
  const won = await dbRun(
    db,
    `update "user" set "reminder_opted_in_at" = ?, "reminder_unsubscribed_at" = null,
       "reminder_timezone" = ?,
       "reminder_unsubscribe_token" = coalesce("reminder_unsubscribe_token", ?)
     where "id" = ? and ("reminder_opted_in_at" is null or "reminder_unsubscribed_at" is not null)`,
    [now.toISOString(), zone, newUnsubscribeToken(), userId],
  )
  if (won === 0) {
    if (zone !== user.timezone) {
      await dbRun(db, `update "user" set "reminder_timezone" = ? where "id" = ?`, [zone, userId])
    }
    return { kind: "already-on" }
  }

  // This request owns the transition: a fresh confirmation is owed for it, whatever an earlier
  // opt-in sent.
  await dbRun(db, `delete from "reminder_email" where "user_id" = ? and "type" = 'confirmation'`, [
    userId,
  ])
  if (!deps.mailer) {
    console.warn("[reminders] no email sender configured; confirmation not sent")
    return { kind: "enabled", confirmationSent: false }
  }
  const key: DeliveryKey = { userId, type: "confirmation", expiryAt: user.endsAt }
  if (!(await claimDelivery(db, key, now))) return { kind: "enabled", confirmationSent: false }
  const job = await loadDeliveryJob(db, key, now)
  if (!job) {
    await dropDelivery(db, key)
    return { kind: "enabled", confirmationSent: false }
  }
  const confirmationSent = await deliver(db, deps, deps.mailer, job, now)
  return { kind: "enabled", confirmationSent }
}

/**
 * One-click opt-out by unguessable token, sessionless so it works from any mail client. Stops the
 * reminder emails only — transactional sends are untouched. Returns false for an unknown token or
 * a repeat; callers answer both identically so the route is not a token oracle.
 */
export async function unsubscribeReminders(db: Db, token: string): Promise<boolean> {
  if (!token || token.length > 128) return false
  const changes = await dbRun(
    db,
    `update "user" set "reminder_unsubscribed_at" = ?
     where "reminder_unsubscribe_token" = ? and "reminder_unsubscribed_at" is null`,
    [new Date().toISOString(), token],
  )
  return changes > 0
}

/** Records the wallet-reported claim; add-only, so the reminder stop signal is never un-set. */
export async function recordTagClaimed(db: Db, userId: string): Promise<void> {
  await dbRun(
    db,
    `update "user" set "tag_claimed_at" = ? where "id" = ? and "tag_claimed_at" is null`,
    [new Date().toISOString(), userId],
  )
}

// ---------------------------------------------------------------------------
// The sweep.
// ---------------------------------------------------------------------------

interface DueRow {
  userId: string
  expiryAt: string | Date
  /** The ledger row's lease; null for a send never tried. */
  claimedAt: string | Date | null
}

/** Sends the sweep owes: confirmations that failed at opt-in and the expiry reminders whose window
 * has opened. A send never tried comes first, then the one tried longest ago, so sends that keep
 * failing take their turn behind the rest; ties go to the nearest deadline. A send holding a live
 * lease is somebody else's. */
async function dueDeliveries(db: Db, now: Date): Promise<DeliveryKey[]> {
  const staleBefore = new Date(now.getTime() - DELIVERY_LEASE_MS).toISOString()
  const confirmations = await dbAll<DueRow>(
    db,
    `select r."user_id" as "userId", r."expiry_at" as "expiryAt", r."claimed_at" as "claimedAt"
     from "reminder_email" r join "user" u on u."id" = r."user_id"
     where r."type" = 'confirmation' and r."sent_at" is null and r."claimed_at" <= ?
       and u."reminder_opted_in_at" is not null and u."reminder_unsubscribed_at" is null
       and u."email" is not null`,
    [staleBefore],
  )
  const expiries = await dbAll<DueRow>(
    db,
    `select u."id" as "userId", u."reservation_ends_at" as "expiryAt", r."claimed_at" as "claimedAt"
     from "user" u
     left join "reminder_email" r
       on r."user_id" = u."id" and r."type" = 'expiry_24h'
         and r."expiry_at" = u."reservation_ends_at"
     where u."reminder_opted_in_at" is not null
       and u."reminder_unsubscribed_at" is null
       and u."tag_claimed_at" is null
       and u."email" is not null
       and u."handle" is not null
       and u."reservation_ends_at" is not null
       and (r."id" is null or (r."sent_at" is null and r."claimed_at" <= ?))`,
    [staleBefore],
  )
  const lastTried = (r: DueRow) =>
    r.claimedAt === null ? -Infinity : new Date(r.claimedAt).getTime()
  return [
    ...confirmations.map((r) => ({ ...r, type: "confirmation" as const })),
    // Window math in JS: the two dialects store timestamps differently, and the table is small.
    ...expiries
      .filter((r) => inExpiryWindow(r.expiryAt, now))
      .map((r) => ({ ...r, type: "expiry_24h" as const })),
  ]
    .sort(
      (a, b) =>
        lastTried(a) - lastTried(b) ||
        new Date(a.expiryAt).getTime() - new Date(b.expiryAt).getTime(),
    )
    .map(({ userId, expiryAt, type }) => ({ userId, expiryAt, type }))
}

export interface ReminderSweepSummary {
  sent: number
  failed: number
}

export interface SweepOptions {
  /** The clock the window and the leases are judged by; tests set it. */
  now?: Date
  /** Sends per invocation; what is left waits for the next tick. */
  maxSends?: number
  /** Wall-clock budget per invocation, well inside the API function's timeout. */
  budgetMs?: number
}

/**
 * Delivers what the ledger owes: run every few minutes (EventBridge Scheduler on the API function,
 * `pnpm reminders:send` locally); the ± window in the acceptance criteria is the schedule's period.
 * Each invocation is bounded in sends and in time so a slow provider cannot run it into the
 * function timeout; an interrupted send is picked up by the next tick once its lease runs out.
 */
export async function sendDueReminders(
  db: Db,
  deps: ReminderDeps,
  { now = new Date(), maxSends = 20, budgetMs = 20_000 }: SweepOptions = {},
): Promise<ReminderSweepSummary> {
  const summary: ReminderSweepSummary = { sent: 0, failed: 0 }
  if (!deps.mailer) {
    console.error("[reminders] no email sender configured; reminder sweep is a no-op")
    return summary
  }
  const startedAt = Date.now()
  for (const key of await dueDeliveries(db, now)) {
    if (summary.sent + summary.failed >= maxSends || Date.now() - startedAt >= budgetMs) break
    if (!(await claimDelivery(db, key, now))) continue
    const job = await loadDeliveryJob(db, key, now)
    if (!job) {
      await dropDelivery(db, key)
      continue
    }
    if (await deliver(db, deps, deps.mailer, job, now)) summary.sent += 1
    else summary.failed += 1
  }
  return summary
}
