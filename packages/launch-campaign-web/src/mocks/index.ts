// Single swap point for every dynamic value in the waitlist flow (ULT-560).
// The shapes below are the de-facto contract the backend has to fulfil; real
// definitions land with ULT-453 (queue positioning). Nothing outside this
// module hardcodes a dynamic value.

export type RoleId = "past-zk-user"

export interface WaitlistUser {
  /** The picked name, without the @ (registration-fee.md Campaign). */
  handle: string
  /** Payment tag, derived from the handle. */
  tag: string
  avatarUrl: string
  /** Sign-ups through this user's invite links, per source type (the user row's
   * invite_count_general / invite_count_share_on_x columns). */
  inviteCountGeneral: number
  inviteCountShareOnX: number
  /** The tag registers free. Set by the session, never derived on the client. */
  tagEarned: boolean
}

export interface QueueStats {
  position: number
  /** Spots moved up today ("+X spots today!"). */
  deltaToday: number
  estimatedWaitDays: number
}

export type SignOutcome = "success" | "already-claimed" | "failure"

/** Pre-filled X post draft; the compose helper appends the invite link line. */
export const SHARE_POST_DRAFT =
  "No one should see what I spend my money on. Now, no one can. Public tags, private everything else."

// ---------------------------------------------------------------------------
// Dev knobs: make every state reachable without editing code. Driven by the
// dev panel (gear button) and by URL params, e.g.
//   ?screen=queue  ?lookup=one-role  ?sign=already-claimed  ?waiver=expired  ?reset=1
//   ?refusal=InAppBrowser (or NotSupportedError, ...): the sign-up sheet opens on that refusal
//   ?as=x-iphone|x-android|iphone-app|android-app|telegram-iphone: the page reads as that app's browser
// Active in dev builds; production builds must opt in with VITE_ENABLE_DEV_TOOLS=true
// (set on Vercel previews while the front end runs on mocks).
// ---------------------------------------------------------------------------

export const DEV_TOOLS_ENABLED =
  import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEV_TOOLS === "true"

/**
 * Deployment tier, from VITE_CAMPAIGN_ENV in the Vercel project env ("prod" on production,
 * "staging" on the staging environment, "dev" on preview). `pnpm dev` reports "local"; a built
 * bundle missing the var counts as "dev" so nothing can accidentally pass for production.
 */
export type CampaignEnv = "local" | "dev" | "staging" | "prod"

export const CAMPAIGN_ENV: CampaignEnv = import.meta.env.DEV
  ? "local"
  : import.meta.env.VITE_CAMPAIGN_ENV === "prod"
  ? "prod"
  : import.meta.env.VITE_CAMPAIGN_ENV === "staging"
  ? "staging"
  : "dev"

export const IS_PRODUCTION = CAMPAIGN_ENV === "prod"

/** Free-tag window state. "auto" uses the real clock; the others force it open or closed. */
export type WaiverPolicy = "auto" | "free" | "expired"

export interface DevKnobs {
  /** Outcome of the next address lookup. "auto" runs the real local tree check (src/eligibility). */
  lookup: "auto" | "not-found" | "one-role" | "claimed"
  /** Free-tag window for the deposit quote. */
  waiver: WaiverPolicy
  /** Outcome of the next signature attempt. "success" runs the real sign/prove/submit flow. */
  sign: SignOutcome
  /** Mock latency in ms for forced lookup / signing outcomes. */
  latencyMs: number
}

export const devKnobs: DevKnobs = {
  lookup: "auto",
  waiver: "auto",
  sign: "success",
  latencyMs: 900,
}

// ---------------------------------------------------------------------------
// Persistence. Client-side for now; each key is a stand-in for a field on the
// server-side user record at integration time.
// ---------------------------------------------------------------------------

const KEYS = {
  JOINED: "lcw.joined",
  VERIFIED_ROLES: "lcw.verified-roles",
  TAG_SHARED: "lcw.tag-shared",
  LAST_USER: "lcw.last-user",
}

const params = new URLSearchParams(window.location.search)
if (DEV_TOOLS_ENABLED) {
  if (params.get("reset") === "1") resetAllPersistence()
  const lookup = params.get("lookup")
  if (lookup === "not-found" || lookup === "one-role" || lookup === "claimed")
    devKnobs.lookup = lookup
  const sign = params.get("sign")
  if (sign === "already-claimed" || sign === "failure" || sign === "success") devKnobs.sign = sign
  const waiver = params.get("waiver")
  if (waiver === "auto" || waiver === "free" || waiver === "expired") devKnobs.waiver = waiver
}

// "landing" | "verified" | "queue" | null
export const initialScreenParam = DEV_TOOLS_ENABLED ? params.get("screen") : null

/** A passkey refusal's error name to open the sign-up sheet on, with no ceremony run. */
export const devRefusalParam = DEV_TOOLS_ENABLED ? params.get("refusal") : null

/** The apps' built-in browsers `?as=` stands in for, so each in-app card opens from one URL. */
const DEV_USER_AGENTS: Record<string, string> = {
  "x-iphone":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.80",
  "x-android":
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36 TwitterAndroid",
  "iphone-app":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 370.0.0.0.0",
  "android-app":
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36",
  // Safari's user agent; the bridge set below is what names it.
  "telegram-iphone":
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/22F76 Safari/604.1",
}
const devAs = DEV_TOOLS_ENABLED ? params.get("as") ?? "" : ""
const devUserAgent = DEV_USER_AGENTS[devAs]
if (devUserAgent) Object.defineProperty(navigator, "userAgent", { get: () => devUserAgent })
if (devAs === "telegram-iphone") Object.assign(window, { TelegramWebviewProxy: {} })

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

// ---------------------------------------------------------------------------
// Mock API. Every method mirrors a backend call the integration will supply.
// ---------------------------------------------------------------------------

export function tagForHandle(handle: string): string {
  return `${handle}.zk.money`
}

export const mockUser: WaitlistUser = {
  handle: "honktheg00se",
  tag: tagForHandle("honktheg00se"),
  avatarUrl: new URL("../assets/avatar-goose.png", import.meta.url).href,
  // Mid-progress by default, so a dev jump lands on Tag Reserved, not Tag Claimed.
  inviteCountGeneral: 1,
  inviteCountShareOnX: 0,
  tagEarned: false,
}

export function referralLink(user: WaitlistUser): string {
  return `invite.zk.money/@${user.handle}`
}

// ---------------------------------------------------------------------------
// Live queue stats. Mocked as a slowly drifting feed so the UI demonstrably
// updates live; the backend replaces this with real polling or a socket.
// ---------------------------------------------------------------------------

type StatsListener = (stats: QueueStats) => void

let stats: QueueStats = {
  position: 4032,
  deltaToday: 241,
  estimatedWaitDays: 4,
}

const statsListeners = new Set<StatsListener>()

/** While set, the position is pinned and the drift only moves the other stats. */
let positionOverride: number | null = null

export function setQueuePositionOverride(position: number | null): void {
  positionOverride = position
  if (position !== null) stats = { ...stats, position }
  statsListeners.forEach((cb) => cb(stats))
}

setInterval(() => {
  const moveUp = Math.random() < 0.5 ? 1 : 0
  stats = {
    ...stats,
    position: positionOverride ?? Math.max(1, stats.position - moveUp),
    deltaToday: stats.deltaToday + moveUp,
  }
  statsListeners.forEach((cb) => cb(stats))
}, 4000)

export function getQueueStats(): QueueStats {
  return stats
}

export function subscribeQueueStats(cb: StatsListener): () => void {
  statsListeners.add(cb)
  return () => statsListeners.delete(cb)
}

// ---------------------------------------------------------------------------
// Completed-action persistence.
// ---------------------------------------------------------------------------

/** Stand-in for the server-backed session: a reload restores a joined user straight to Queue Actions. */
export function isJoined(): boolean {
  return readJson<boolean>(KEYS.JOINED, false)
}

export function setJoined(joined: boolean): void {
  localStorage.setItem(KEYS.JOINED, JSON.stringify(joined))
}

/** Set once an account has signed in on this browser. A later visit with no session lands on the
 * sign-in page instead of the landing page. Only a full persistence reset clears it. */
export function getVerifiedRoles(): RoleId[] {
  return readJson<RoleId[]>(KEYS.VERIFIED_ROLES, [])
}

export function setVerifiedRoles(roles: RoleId[]): void {
  localStorage.setItem(KEYS.VERIFIED_ROLES, JSON.stringify(roles))
}

export function isTagShared(): boolean {
  return readJson<boolean>(KEYS.TAG_SHARED, false)
}

/**
 * Mock stand-in: flipping this when the X composer opens proves nothing (the user can close it,
 * the popup can be blocked). At integration the completed state comes from the backend verifying
 * a qualifying post on the authenticated X account before granting the queue jump.
 */
export function setTagShared(shared: boolean): void {
  localStorage.setItem(KEYS.TAG_SHARED, JSON.stringify(shared))
}

/** Handle of the account the persisted completion state below belongs to. */
export function getLastUserHandle(): string | null {
  return readJson<string | null>(KEYS.LAST_USER, null)
}

export function setLastUserHandle(handle: string): void {
  localStorage.setItem(KEYS.LAST_USER, JSON.stringify(handle))
}

/** Wipes everything scoped to one account: verified roles, tag-shared. A different X account on
 * the same browser must never inherit these. */
export function clearCompletionState(): void {
  for (const key of [KEYS.VERIFIED_ROLES, KEYS.TAG_SHARED, KEYS.LAST_USER]) {
    localStorage.removeItem(key)
  }
}

export function resetAllPersistence(): void {
  Object.values(KEYS).forEach((key) => localStorage.removeItem(key))
}
