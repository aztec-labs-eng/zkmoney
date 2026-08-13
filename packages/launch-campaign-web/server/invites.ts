// Invite links: opaque 7-char codes owned by a user (or by us, user_id null, for bot-issued
// links), one per source type, both pointing at the owner's OG card. Visits are tracked and drop
// the code into a cookie; the sign-up hook reads that cookie to attribute the referral and award
// the inviter. Pure domain module: no h3/auth imports (auth.ts calls into it from its hooks).

import { randomBytes, randomUUID } from "node:crypto"
import {
  INVITE_CODE_ALPHABET,
  INVITE_CODE_LENGTH,
  INVITE_COOKIE_NAME,
  INVITE_LINK_SOURCE_TYPE,
  INVITE_LINK_SOURCE_TYPES,
  type InviteLinkSourceType,
} from "../lib/invite/constants"
import { dbGet, dbAll, dbRun, type Db } from "./db"
import { debugLog } from "./log"
import type { OgImageService } from "./og-image"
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

export async function recordInviteVisit(
  db: Db,
  inviteLinkId: string,
  visit: InviteVisit,
): Promise<void> {
  await dbRun(
    db,
    `insert into "invite_link_visit" ("id", "invite_link_id", "ip", "user_agent", "referer", "accept_language", "country", "city", "visited_at")
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomUUID(),
      inviteLinkId,
      visit.ip,
      visit.userAgent,
      visit.referer,
      visit.acceptLanguage,
      visit.country,
      visit.city,
      new Date().toISOString(),
    ],
  )
}

export function inviteCodeFromCookieHeader(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${INVITE_COOKIE_NAME}=([^;]+)`))
  return match ? match[1] : null
}

export interface SignedUpUser {
  id: string
  handle: string | null
}

// Per-source-type sign-up tally on the inviter's user row (columns from migration 0007).
const INVITE_COUNT_COLUMN: Record<InviteLinkSourceType, string> = {
  [INVITE_LINK_SOURCE_TYPE.GENERAL_INVITE]: "invite_count_general",
  [INVITE_LINK_SOURCE_TYPE.SHARE_TAG_ON_X]: "invite_count_share_on_x",
}

/**
 * Referral attribution for a brand-new user: resolve the invite cookie to a link, stamp the code
 * on the user row, record the referral, and credit the inviter (their per-source-type counter
 * plus the invite-signup reward). The invited-user unique key makes a user attributable exactly
 * once, and self-referral is impossible (a new user owns no links yet) but guarded anyway.
 */
export async function attributeSignUp(
  db: Db,
  user: SignedUpUser,
  inviteCode: string | null,
): Promise<void> {
  if (!inviteCode) return
  const link = await findInviteByCode(db, inviteCode)
  if (!link || link.userId === user.id) return
  await dbRun(db, `update "user" set "referred_by_invite_code" = ? where "id" = ?`, [
    link.code,
    user.id,
  ])
  const recorded = await dbRun(
    db,
    `insert into "invite_referral" ("id", "invite_link_id", "inviter_user_id", "invited_user_id", "created_at")
     values (?, ?, ?, ?, ?) on conflict do nothing`,
    [randomUUID(), link.id, link.userId, user.id, new Date().toISOString()],
  )
  if (recorded > 0 && link.userId) {
    // Undefined for source types the DB may grow that have no tally column yet.
    const column = INVITE_COUNT_COLUMN[link.sourceType] as string | undefined
    if (column) {
      await dbRun(db, `update "user" set "${column}" = "${column}" + 1 where "id" = ?`, [
        link.userId,
      ])
    }
    await awardReward(db, {
      userId: link.userId,
      typeId: "invite-signup",
      invitedUserId: user.id,
      invitedUserHandle: user.handle ?? undefined,
    })
  }
}

/** Fire-and-forget for the OG generation kicked off during a request: on Vercel the platform
 * keeps the function alive via waitUntil; elsewhere the promise just runs. */
export function scheduleBackground(promise: Promise<unknown>): void {
  void promise.catch((error) => console.error("background task failed:", error))
  void import("@vercel/functions")
    .then(({ waitUntil }) => waitUntil(promise.catch(() => {})))
    .catch(() => {})
}

/** Generates (or reuses) the handle's OG card and stamps its key on the user's links. */
export function ensureOgImageInBackground(
  db: Db,
  og: OgImageService | null,
  user: SignedUpUser,
): void {
  if (!og || !user.handle) return
  const handle = user.handle
  debugLog("scheduling og card generation for @%s (user %s)", handle, user.id)
  scheduleBackground(
    og.ensure(handle).then(async (key) => {
      await setInviteLinksOgKey(db, user.id, key)
      debugLog("og card %s stamped on user %s invite links", key, user.id)
    }),
  )
}

/**
 * Everything that happens when a user row is first created: referral attribution from the invite
 * cookie, their own two invite links, and the OG card generation (async; sign-in never waits on
 * xAI/S3).
 */
export async function handleSignUp(
  db: Db,
  og: OgImageService | null,
  user: SignedUpUser,
  requestHeaders: Headers | null,
): Promise<void> {
  await attributeSignUp(db, user, inviteCodeFromCookieHeader(requestHeaders?.get("cookie") ?? null))
  await ensureInviteLinks(db, user.id)
  ensureOgImageInBackground(db, og, user)
}
