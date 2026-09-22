/**
 * Reminder emails (ULT-1048): a confirmation the moment reminders are turned on from the CLAIM TAG
 * pill, and one reminder 24 hours before the reservation lapses. Pure domain module — the mail
 * sender, the telemetry capture, and the site URL are injected; the concrete ones are wired in
 * auth.ts (createServerContext) and reminder-sweep.ts.
 *
 * The expiry reminder is claimed exactly once per (user, reservation deadline) through the
 * reminder_email ledger's unique index, so concurrent sweeps cannot double-send; the row is
 * released again when the send fails, so the next sweep retries. A tag whose claim the wallet
 * reported (user.tag_claimed_at, POST /api/registration/claimed) is never reminded.
 */

import { randomBytes, randomUUID } from "node:crypto"
import { dbAll, dbGet, dbRun, type Db } from "./db"
import type { EmailSender } from "./email"
import type { EventCapture } from "./posthog"

export type ReminderEmailType = "confirmation" | "expiry_24h"

/** How long before the reservation deadline the reminder goes out. */
export const EXPIRY_REMINDER_LEAD_MS = 24 * 3_600_000

export interface ReminderDeps {
  /** null = email unconfigured; reminders still enable, nothing is sent. */
  mailer: EmailSender | null
  /** Server-side telemetry (reminder_email_sent); null = PostHog unconfigured. */
  events: EventCapture | null
  /** Origin the claim CTA and the unsubscribe link point at. */
  siteUrl: string
}

/** The claim-flow deep link the emails' primary CTA opens. */
export function claimCtaUrl(siteUrl: string): string {
  return `${siteUrl.replace(/\/$/, "")}/?utm_source=email&utm_medium=reminder&utm_campaign=reserve-claim`
}

export function unsubscribeUrl(siteUrl: string, token: string): string {
  return `${siteUrl.replace(/\/$/, "")}/api/reminders/unsubscribe?token=${encodeURIComponent(token)}`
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
  const cta = claimCtaUrl(args.siteUrl)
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
  timezone: string | null
  token: string | null
}

const SELECT_REMINDER_USER = `select "id", "email", "handle",
  "reservation_ends_at" as "endsAt",
  "reminder_opted_in_at" as "optedInAt",
  "reminder_unsubscribed_at" as "unsubscribedAt",
  "reminder_timezone" as "timezone",
  "reminder_unsubscribe_token" as "token"
from "user"`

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

async function recordSend(
  db: Db,
  userId: string,
  type: ReminderEmailType,
  expiryAt: string | Date,
): Promise<boolean> {
  const changes = await dbRun(
    db,
    `insert into "reminder_email" ("id", "user_id", "type", "expiry_at", "sent_at")
     values (?, ?, ?, ?, ?)
     on conflict ("user_id", "type", "expiry_at") do nothing`,
    [randomUUID(), userId, type, new Date(expiryAt).toISOString(), new Date().toISOString()],
  )
  return changes > 0
}

function captureSent(
  deps: ReminderDeps,
  type: ReminderEmailType,
  tag: string,
  expiryAt: string | Date,
): void {
  if (!deps.events) return
  void deps
    .events([
      {
        event: "reminder_email_sent",
        properties: { type, tag, expiry_at: new Date(expiryAt).toISOString() },
      },
    ])
    .catch((error) => console.error("[reminders] telemetry capture failed:", error))
}

export type EnableRemindersResult =
  | { kind: "enabled"; confirmationSent: boolean }
  | { kind: "already-on" }
  | { kind: "no-email" }
  | { kind: "no-reservation" }

/**
 * Turns reminder emails on for the signed-in user and sends the confirmation. Idempotent while on:
 * a repeat only refreshes the stored timezone. Re-enabling after an unsubscribe clears the opt-out
 * and sends a fresh confirmation. The opt-in stands even when the confirmation send fails — the
 * user asked for the expiry reminder, and that one has its own retrying sweep.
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
  if (user.optedInAt && !user.unsubscribedAt) {
    if (zone !== user.timezone) {
      await dbRun(db, `update "user" set "reminder_timezone" = ? where "id" = ?`, [zone, userId])
    }
    return { kind: "already-on" }
  }

  const token = user.token ?? newUnsubscribeToken()
  await dbRun(
    db,
    `update "user" set "reminder_opted_in_at" = ?, "reminder_unsubscribed_at" = null,
       "reminder_timezone" = ?, "reminder_unsubscribe_token" = ? where "id" = ?`,
    [new Date().toISOString(), zone, token, userId],
  )

  let confirmationSent = false
  if (deps.mailer) {
    const email = renderReminderEmail({
      type: "confirmation",
      tag: user.handle,
      expiryAt: new Date(user.endsAt),
      timezone: zone,
      siteUrl: deps.siteUrl,
      unsubscribeToken: token,
    })
    confirmationSent = await deps.mailer.send({ to: user.email, ...email })
    if (confirmationSent) {
      await recordSend(db, userId, "confirmation", user.endsAt)
      captureSent(deps, "confirmation", user.handle, user.endsAt)
    }
  } else {
    console.warn("[reminders] no email sender configured; confirmation not sent")
  }
  return { kind: "enabled", confirmationSent }
}

/**
 * One-click opt-out by unguessable token, sessionless so it works from any mail client. Stops the
 * expiry reminder only — transactional sends are untouched. Returns false for an unknown token or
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

interface DueReminderRow {
  id: string
  email: string
  handle: string
  endsAt: string | Date
  timezone: string | null
  token: string
}

/** Opted-in, not opted-out, unclaimed users whose deadline sits inside the 24h window. The ledger
 * anti-join keys on the exact deadline, so a re-reserved tag earns a fresh reminder. */
async function dueExpiryReminders(db: Db, now: Date): Promise<DueReminderRow[]> {
  const rows = await dbAll<DueReminderRow>(
    db,
    `select u."id", u."email", u."handle", u."reservation_ends_at" as "endsAt",
            u."reminder_timezone" as "timezone", u."reminder_unsubscribe_token" as "token"
     from "user" u
     where u."reminder_opted_in_at" is not null
       and u."reminder_unsubscribed_at" is null
       and u."tag_claimed_at" is null
       and u."email" is not null
       and u."handle" is not null
       and u."reservation_ends_at" is not null
       and not exists (
         select 1 from "reminder_email" r
         where r."user_id" = u."id" and r."type" = 'expiry_24h'
           and r."expiry_at" = u."reservation_ends_at")`,
  )
  // Window math in JS: the two dialects store timestamps differently, and the sweep runs on a
  // table small enough to filter here.
  return rows.filter((row) => {
    const endsAt = new Date(row.endsAt).getTime()
    return endsAt > now.getTime() && endsAt - EXPIRY_REMINDER_LEAD_MS <= now.getTime()
  })
}

export interface ReminderSweepSummary {
  sent: number
  failed: number
}

/**
 * Sends the due 24h-before-expiry reminders. Run every few minutes (EventBridge Scheduler on the
 * API function, `pnpm reminders:send` locally); the ± window in the acceptance criteria is the
 * schedule's period.
 */
export async function sendDueExpiryReminders(
  db: Db,
  deps: ReminderDeps,
  now = new Date(),
): Promise<ReminderSweepSummary> {
  const summary: ReminderSweepSummary = { sent: 0, failed: 0 }
  if (!deps.mailer) {
    console.error("[reminders] no email sender configured; expiry sweep is a no-op")
    return summary
  }
  for (const row of await dueExpiryReminders(db, now)) {
    // The ledger row is the claim on this send; losing the conflict means another sweep has it.
    if (!(await recordSend(db, row.id, "expiry_24h", row.endsAt))) continue
    const email = renderReminderEmail({
      type: "expiry_24h",
      tag: row.handle,
      expiryAt: new Date(row.endsAt),
      timezone: row.timezone,
      siteUrl: deps.siteUrl,
      unsubscribeToken: row.token,
    })
    const sent = await deps.mailer.send({ to: row.email, ...email })
    if (sent) {
      summary.sent += 1
      captureSent(deps, "expiry_24h", row.handle, row.endsAt)
    } else {
      summary.failed += 1
      // Release the claim so the next sweep retries while the window is still open.
      await dbRun(
        db,
        `delete from "reminder_email" where "user_id" = ? and "type" = 'expiry_24h' and "expiry_at" = ?`,
        [row.id, new Date(row.endsAt).toISOString()],
      )
    }
  }
  return summary
}
