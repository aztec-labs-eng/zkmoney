// Invite links: opaque 7-char codes owned by a user (or by us, user_id null, for bot-issued
// links), one per source type, both pointing at the owner's OG card. Visits are tracked (once per
// visitor per day) and drop the code into a cookie; the sign-up hook reads the page's arrival code,
// else that cookie, to record the referral, and the invited user's first reservation credits the
// inviter. Pure domain module: no HTTP/auth imports (auth.ts calls into it from its hooks).

import { createHmac, randomBytes, randomUUID } from "node:crypto"
import { rateLimitSubject } from "@obsidion/core/rate-limit"
import {
  INVITE_CODE_ALPHABET,
  INVITE_CODE_HEADER,
  INVITE_CODE_LENGTH,
  INVITE_CODE_RE,
  INVITE_LINK_SOURCE_TYPE,
  INVITE_LINK_SOURCE_TYPES,
  INVITE_TAG_RE,
  inviteCodeFromCookies,
  type InviteLinkSourceType,
} from "../../lib/invite/constants"
import { dbGet, dbAll, dbRun, dbTransaction, type Db } from "./db"
import { recordSignupSource, sourceFromCookieHeader } from "./trafficSource"
import { debugLog } from "./log"
import type { OgEnsureOptions, OgImageService } from "./og-image"
import { awardReward } from "./rewards"

export interface InviteLinkRow {
  id: string
  code: string
  userId: string | null
  sourceType: InviteLinkSourceType
  ogImageKey: string | null
}

// 243 is the largest multiple of 27 below 256; rejecting bytes above it keeps the draw uniform.
export function generateInviteCode(): string {
  let code = ""
  while (code.length < INVITE_CODE_LENGTH) {
    for (const byte of randomBytes(16)) {
      if (byte >= 243) continue
      code += INVITE_CODE_ALPHABET[byte % INVITE_CODE_ALPHABET.length]
      if (code.length === INVITE_CODE_LENGTH) break
    }
  }
  return code
}

const SELECT_LINK = `select "id", "code", "user_id" as "userId", "source_type" as "sourceType", "og_image_key" as "ogImageKey" from "invite_link"`

export async function findInviteByCode(db: Db, code: string): Promise<InviteLinkRow | null> {
  return dbGet<InviteLinkRow>(db, `${SELECT_LINK} where "code" = ?`, [code])
}

/** The general-invite link behind the public invite.zk.money/@{tag} form of the URL. */
export async function findInviteByHandle(db: Db, handle: string): Promise<InviteLinkRow | null> {
  if (!INVITE_TAG_RE.test(handle)) return null
  return dbGet<InviteLinkRow>(
    db,
    `${SELECT_LINK} where "source_type" = ?
     and "user_id" = (select "id" from "user" where lower("handle") = lower(?))`,
    [INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE, handle],
  )
}

export async function listUserInviteLinks(db: Db, userId: string): Promise<InviteLinkRow[]> {
  return dbAll<InviteLinkRow>(db, `${SELECT_LINK} where "user_id" = ? order by "source_type"`, [
    userId,
  ])
}

/** The user's one link per source type, creating missing ones. Idempotent and race-safe: the
 * (user, source) unique index arbitrates concurrent creates, a code collision just redraws. */
export async function ensureInviteLinks(db: Db, userId: string): Promise<InviteLinkRow[]> {
  for (const sourceType of INVITE_LINK_SOURCE_TYPES) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await dbGet<InviteLinkRow>(
        db,
        `${SELECT_LINK} where "user_id" = ? and "source_type" = ?`,
        [userId, sourceType],
      )
      if (existing) break
      const inserted = await dbRun(
        db,
        `insert into "invite_link" ("id", "code", "user_id", "source_type", "og_image_key", "created_at")
         values (?, ?, ?, ?, ?, ?) on conflict do nothing`,
        [randomUUID(), generateInviteCode(), userId, sourceType, null, new Date().toISOString()],
      )
      if (inserted > 0) break
    }
  }
  return listUserInviteLinks(db, userId)
}

/** The handle a link's card shows: its owner's, null for bot-issued links and nameless owners. */
export async function inviteOwnerHandle(db: Db, link: InviteLinkRow): Promise<string | null> {
  if (!link.userId) return null
  const owner = await dbGet<{ handle: string | null }>(
    db,
    `select "handle" from "user" where "id" = ?`,
    [link.userId],
  )
  return owner?.handle ?? null
}

export async function setInviteLinksOgKey(db: Db, userId: string, key: string): Promise<void> {
  await dbRun(db, `update "invite_link" set "og_image_key" = ? where "user_id" = ?`, [key, userId])
}

export interface InviteVisit {
  ip: string | null
  userAgent: string | null
  referer: string | null
  acceptLanguage: string | null
  country: string | null
  city: string | null
}

/** Link-preview fetchers and other clients that name themselves as automated. */
const SELF_DECLARED_BOT =
  /bot(?:[/);-]|$)|crawl|spider|slurp|facebookexternalhit|whatsapp|curl\/|wget\//i

export function isSelfDeclaredBot(userAgent: string | null): boolean {
  return userAgent !== null && SELF_DECLARED_BOT.test(userAgent)
}

/**
 * Records a visit at most once per link, visitor and UTC day, so a client reloading or polling a
 * link counts once. The visitor is the address's rate-limit subject (an IPv6 /64), held only as a
 * digest keyed by `pepper`. Self-declared bots are not recorded.
 */
export async function recordInviteVisit(
  db: Db,
  inviteLinkId: string,
  visit: InviteVisit,
  pepper: string,
  now: Date = new Date(),
): Promise<void> {
  if (isSelfDeclaredBot(visit.userAgent)) return
  const visitedAt = now.toISOString()
  const visitKey = visit.ip
    ? createHmac("sha256", pepper)
        .update(`invite-visit ${visitedAt.slice(0, 10)} ${rateLimitSubject(visit.ip)}`)
        .digest("hex")
    : null
  await dbRun(
    db,
    `insert into "invite_link_visit" ("id", "invite_link_id", "ip", "user_agent", "referer", "accept_language", "country", "city", "visited_at", "visit_key")
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict ("invite_link_id", "visit_key") do nothing`,
    [
      randomUUID(),
      inviteLinkId,
      visit.ip,
      visit.userAgent,
      visit.referer,
      visit.acceptLanguage,
      visit.country,
      visit.city,
      visitedAt,
      visitKey,
    ],
  )
}

/** The sign-up's invite code: the one the page arrived with when it names a link, else the cookie. */
async function signUpInviteCode(db: Db, headers: Headers | null): Promise<string | null> {
  const arrival = headers?.get(INVITE_CODE_HEADER)
  if (arrival && INVITE_CODE_RE.test(arrival) && (await findInviteByCode(db, arrival))) {
    return arrival
  }
  return inviteCodeFromCookies(headers?.get("cookie") ?? null)
}

export interface SignedUpUser {
  id: string
  handle: string | null
}

// Per-source-type tally of credited referrals on the inviter's user row (columns from migration
// 0007).
const INVITE_COUNT_COLUMN: Record<InviteLinkSourceType, string> = {
  [INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE]: "invite_count_general",
  [INVITE_LINK_SOURCE_TYPE.SHARE_TAG_ON_X]: "invite_count_share_on_x",
}

/**
 * Referral attribution for a brand-new user: resolve the invite code to a link, stamp the code
 * on the user row, and record a pending referral. Nothing is credited here: the inviter earns the
 * referral when this user reserves a tag (`confirmReferral`). The invited-user unique key makes a
 * user attributable exactly once, and self-referral is impossible (a new user owns no links yet)
 * but guarded anyway.
 */
export async function attributeSignUp(
  db: Db,
  user: SignedUpUser,
  inviteCode: string | null,
): Promise<void> {
  if (!inviteCode) return
  const link = await findInviteByCode(db, inviteCode)
  if (!link || link.userId === user.id) return
  await dbTransaction(db, async (tx) => {
    await dbRun(tx, `update "user" set "referred_by_invite_code" = ? where "id" = ?`, [
      link.code,
      user.id,
    ])
    await dbRun(
      tx,
      `insert into "invite_referral" ("id", "invite_link_id", "inviter_user_id", "invited_user_id", "created_at")
       values (?, ?, ?, ?, ?) on conflict do nothing`,
      [randomUUID(), link.id, link.userId, user.id, new Date().toISOString()],
    )
  })
}

/**
 * Credits the inviter for `invitedUserId`'s first reservation: stamps the referral, bumps the
 * inviter's per-source-type counter and awards the invite reward, all in the caller's transaction.
 * The stamp's `reserved_at is null` guard is what makes this once per invitee for life: a
 * re-reserve, a lapse or a second name touches no row and credits nothing. Returns the inviter's
 * id when a credit was written, null otherwise (no pending referral, or a bot-issued link).
 */
export async function confirmReferral(
  tx: Db,
  invitedUserId: string,
  invitedUserHandle: string | null,
): Promise<string | null> {
  const stamped = await dbRun(
    tx,
    `update "invite_referral" set "reserved_at" = ? where "invited_user_id" = ? and "reserved_at" is null`,
    [new Date().toISOString(), invitedUserId],
  )
  if (stamped === 0) return null
  const referral = await dbGet<{ inviterId: string | null; sourceType: InviteLinkSourceType }>(
    tx,
    `select r."inviter_user_id" as "inviterId", l."source_type" as "sourceType"
     from "invite_referral" r join "invite_link" l on l."id" = r."invite_link_id"
     where r."invited_user_id" = ?`,
    [invitedUserId],
  )
  if (!referral?.inviterId) return null
  // Undefined for source types the DB may grow that have no tally column yet.
  const column = INVITE_COUNT_COLUMN[referral.sourceType] as string | undefined
  if (column) {
    await dbRun(tx, `update "user" set "${column}" = "${column}" + 1 where "id" = ?`, [
      referral.inviterId,
    ])
  }
  await awardReward(tx, {
    userId: referral.inviterId,
    typeId: "invite-signup",
    invitedUserId,
    invitedUserHandle: invitedUserHandle ?? undefined,
  })
  return referral.inviterId
}

/** Off-request work kicked off during a request. Resolves once the work is HANDED OFF (not
 * done): the in-process runner floats the promise and resolves immediately; the Lambda runner
 * (src/api/aws/background.ts) resolves after dispatching an async self-invocation, since a
 * floated promise would be frozen the moment the response returns. */
export interface BackgroundTasks {
  /** Generates (or reuses) the handle's OG card and stamps its key on the user's links. */
  ensureOgImage(user: SignedUpUser, options?: OgEnsureOptions): Promise<void>
}

/** The actual OG-card work; background runners and the sign-up path call this. Returns the key it
 * stamped on the user's links, null when there was nothing to stamp. */
export async function ensureOgImageNow(
  db: Db,
  og: OgImageService | null,
  user: SignedUpUser,
  options?: OgEnsureOptions,
): Promise<string | null> {
  if (!og || !user.handle) return null
  const handle = user.handle
  debugLog("generating og card for @%s (user %s)", handle, user.id)
  const key = await og.ensure(handle, options)
  if (!key) {
    // Another instance holds the generation lease; it stamps the links when it finishes.
    debugLog("og card for @%s is generating elsewhere, skipping", handle)
    return null
  }
  await setInviteLinksOgKey(db, user.id, key)
  debugLog("og card %s stamped on user %s invite links", key, user.id)
  return key
}

/** Runs the card work inline for up to `waitMs`, then hands it to the background runner. Returns
 * the stamped key, or null when the card is not ready yet. Generation failures propagate. */
export async function ensureOgImageWithin(
  db: Db,
  og: OgImageService | null,
  background: BackgroundTasks,
  user: SignedUpUser,
  waitMs: number,
): Promise<string | null> {
  const generation = ensureOgImageNow(db, og, user)
  generation.catch(() => {}) // surfaced via the race below or retried off-request, never unhandled
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const finished = await Promise.race([
      generation.then((key) => ({ key })),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs)
      }),
    ])
    if (finished) return finished.key
    // This invocation may freeze holding the lease once it responds.
    await background.ensureOgImage(user, { takeover: true })
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** In-process runner for dev, tests, and CLIs: float the promise, log failures. */
export function createInlineBackgroundTasks(db: Db, og: OgImageService | null): BackgroundTasks {
  return {
    async ensureOgImage(user, options) {
      void ensureOgImageNow(db, og, user, options).catch((error) =>
        console.error("background task failed:", error),
      )
    },
  }
}

// Cap on how long the OAuth callback waits for the OG card before handing the work to the
// background runner: far above a normal render (under a second) and safely inside API Gateway's
// 29s limit.
const OG_SIGNUP_WAIT_MS = 15_000

/**
 * Everything that happens when a user row is first created: referral attribution from the invite
 * code (`signUpInviteCode`), their own two invite links, and the OG card. The card generates
 * inline so the page after sign-up has it immediately; past OG_SIGNUP_WAIT_MS the work moves to
 * the background runner (and the invites poll re-ensures) rather than risking the sign-up request
 * timing out. Generation failures propagate to the caller's catch and never block the sign-up.
 */
export async function handleSignUp(
  db: Db,
  og: OgImageService | null,
  background: BackgroundTasks,
  user: SignedUpUser,
  requestHeaders: Headers | null,
): Promise<void> {
  await attributeSignUp(db, user, await signUpInviteCode(db, requestHeaders))
  await recordSignupSource(
    db,
    user.id,
    sourceFromCookieHeader(requestHeaders?.get("cookie") ?? null),
  )
  await ensureInviteLinks(db, user.id)
  await ensureOgImageWithin(db, og, background, user, OG_SIGNUP_WAIT_MS)
}
