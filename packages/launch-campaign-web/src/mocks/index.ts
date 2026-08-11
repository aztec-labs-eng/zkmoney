// Single swap point for every dynamic value in the waitlist flow (ULT-560).
// The shapes below are the de-facto contract the backend has to fulfil; real
// definitions land with ULT-453 (queue positioning). Nothing outside this
// module hardcodes a dynamic value.

export type RoleId = "past-zk-user" | "aztec-sale"

/** Role priority: past zk.money user outranks $AZTEC sale participant. */
export const ROLE_ORDER: RoleId[] = ["past-zk-user", "aztec-sale"]

export const ROLE_LABELS: Record<RoleId, string> = {
  "past-zk-user": "Past zk.money user",
  "aztec-sale": "$AZTEC sale participant",
}

export interface WaitlistUser {
  /** X handle without the @. */
  handle: string
  /** Payment tag, derived from the handle. */
  tag: string
  avatarUrl: string
}

/**
 * Backend-decided admission state of a joined user. "granted" swaps the queue hub for the
 * "You're in!" screen; "denied" has no designed state yet (ULT-560 forbids a rejection screen)
 * and renders the queue hub unchanged.
 */
export type QueueStatus = "queued" | "granted" | "denied"

export interface QueueStats {
  position: number
  /** Spots moved up today ("+X spots today!"). */
  deltaToday: number
  estimatedWaitDays: number
  /** Rolling 24h count of X OAuth join completions (landing page counter). */
  joined24h: number
}

export type RoleLookupResult = { kind: "not-found" } | { kind: "found"; roles: RoleId[] }

export type SignOutcome = "success" | "already-claimed" | "failure"

/** Signature verification result; success carries the verifier-granted roles. */
export type SignResult =
  | { outcome: "success"; roles: RoleId[] }
  | { outcome: "already-claimed" }
  | { outcome: "failure" }

export interface ReferralStats {
  /** Referral link shown and copied everywhere it is user-facing. */
  link: string
  /** Running count of friends who joined via the link. Never locks the row. */
  joinedCount: number
}

export type WalletId = "rainbow" | "metamask" | "coinbase" | "walletconnect"

/** Pre-filled X post draft used by both share-tag entry points. */
export const SHARE_POST_DRAFT =
  "No one should see what I spend my money on. Now, no one can. Public tags... private everything else. Powered by zk.money."

// ---------------------------------------------------------------------------
// Dev knobs: make every state reachable without editing code. Driven by the
// dev panel (gear button) and by URL params, e.g.
//   ?screen=queue  ?lookup=two-roles  ?sign=already-claimed  ?reset=1
// Active in dev builds; production builds must opt in with VITE_ENABLE_DEV_TOOLS=true
// (set on Vercel previews while the front end runs on mocks).
// ---------------------------------------------------------------------------

export const DEV_TOOLS_ENABLED =
  import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEV_TOOLS === "true"

export interface DevKnobs {
  /** Outcome of the next address lookup. "auto" resolves to one role. */
  lookup: "auto" | "not-found" | "one-role" | "two-roles"
  /** Outcome of the next signature attempt. */
  sign: SignOutcome
  /** Mock latency in ms for lookups / signing / OAuth. */
  latencyMs: number
}

export const devKnobs: DevKnobs = {
  lookup: "auto",
  sign: "success",
  latencyMs: 900,
}

// ---------------------------------------------------------------------------
// Persistence. Client-side for now; each key is a stand-in for a field on the
// server-side user record at integration time. NOTIF_SEEN in particular MUST
// move server-side, otherwise the notifications modal reappears on a new
// device or after a cache clear (see ULT-562).
// ---------------------------------------------------------------------------

const KEYS = {
  JOINED: "lcw.joined",
  NOTIF_SEEN: "lcw.notifications-seen",
  VERIFIED_ROLES: "lcw.verified-roles",
  TAG_SHARED: "lcw.tag-shared",
  EMAIL: "lcw.notification-email",
}

const params = new URLSearchParams(window.location.search)
if (DEV_TOOLS_ENABLED) {
  if (params.get("reset") === "1") resetAllPersistence()
  const lookup = params.get("lookup")
  if (lookup === "not-found" || lookup === "one-role" || lookup === "two-roles")
    devKnobs.lookup = lookup
  const sign = params.get("sign")
  if (sign === "already-claimed" || sign === "failure" || sign === "success") devKnobs.sign = sign
}

// "landing" | "verified" | "queue" | null
export const initialScreenParam = DEV_TOOLS_ENABLED ? params.get("screen") : null

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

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
}

export function referralLink(user: WaitlistUser): string {
  return `invite.zk.money/?${user.handle}`
}

/** Simulates the native X OAuth round-trip and returns the joined user. */
export async function joinWithX(): Promise<WaitlistUser> {
  await delay(devKnobs.latencyMs)
  return mockUser
}

/**
 * Address lookup, runs automatically on paste; claim status is NOT knowable here (the nullifier
 * check needs a signature). `flavor` is the role of the flow the lookup was started from, used as
 * the single-role result.
 *
 * Integration constraint (ULT-453): the caller is signed in with X, so the transport must not let
 * the backend link this address to that identity — eligibility discovery needs local data or an
 * unlinkable membership proof, never an authenticated request carrying the raw address.
 */
export async function lookupRoles(_address: string, flavor: RoleId): Promise<RoleLookupResult> {
  await delay(devKnobs.latencyMs)
  switch (devKnobs.lookup) {
    case "not-found":
      return { kind: "not-found" }
    case "two-roles":
      return { kind: "found", roles: ["past-zk-user", "aztec-sale"] }
    default:
      return { kind: "found", roles: [flavor] }
  }
}

/**
 * One signature verifies every role the address holds; already-claimed only surfaces here.
 *
 * Integration constraint (ULT-453): the real request carries a signed challenge / unlinkable proof
 * binding wallet ownership, eligible-set membership, and the claim nullifier. Granted roles come
 * from the verified proof outputs, never from client-supplied role IDs or the raw address.
 * `flavor` is mock plumbing standing in for those outputs, like the `lookupRoles` single-role
 * result.
 */
export async function signToVerify(flavor: RoleId): Promise<SignResult> {
  await delay(devKnobs.latencyMs * 2)
  if (devKnobs.sign !== "success") return { outcome: devKnobs.sign }
  return {
    outcome: "success",
    roles: devKnobs.lookup === "two-roles" ? [...ROLE_ORDER] : [flavor],
  }
}

/**
 * Mock stand-in: the permission prompt alone cannot deliver web push. The real implementation
 * registers a service worker, creates a PushManager subscription, and uploads it to the backend;
 * "granted" must only be reported after all of that completes.
 */
export async function enablePushNotifications(): Promise<NotificationPermission> {
  if (!("Notification" in window)) return "denied"
  return Notification.requestPermission()
}

export async function addNotificationEmail(email: string): Promise<void> {
  await delay(devKnobs.latencyMs)
  localStorage.setItem(KEYS.EMAIL, email)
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
  joined24h: 1200,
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
    joined24h: stats.joined24h + (Math.random() < 0.7 ? 1 : 0),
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
// Referrals. The joined count keeps growing; the invite row never completes.
// ---------------------------------------------------------------------------

let referralJoined = 3

export function getReferralStats(user: WaitlistUser): ReferralStats {
  return { link: referralLink(user), joinedCount: referralJoined }
}

export function setReferralJoined(count: number): void {
  referralJoined = count
  // Referral counts render alongside queue stats; nudge subscribers so the row updates.
  stats = { ...stats }
  statsListeners.forEach((cb) => cb(stats))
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

export function isNotificationsModalSeen(): boolean {
  return readJson<boolean>(KEYS.NOTIF_SEEN, false)
}

export function setNotificationsModalSeen(seen: boolean): void {
  localStorage.setItem(KEYS.NOTIF_SEEN, JSON.stringify(seen))
}

export function resetAllPersistence(): void {
  Object.values(KEYS).forEach((key) => localStorage.removeItem(key))
}
