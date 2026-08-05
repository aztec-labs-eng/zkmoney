// Single swap point for every dynamic value in the waitlist front end (ULT-560: "front end only,
// mock data"). The exported types are the de-facto contract the backend has to fulfil — real
// definitions land in ULT-453. Components consume `api` and never hardcode dynamic values.
//
// Dev controls (all optional, for exercising every state without a backend):
//   URL params    ?screen=landing|verified|queue|in   entry screen
//                 ?handle=<xHandle>                   mock user handle
//                 ?zk=verified&aztec=verified         pre-verified rows
//                 ?share=completed                    share row completed
//                 ?joined=<n>                         invite row join count
//                 ?notif=auto|seen                    notifications prompt: force-auto or mark seen
//                 ?dev=1                              show the states panel in prod builds
//   States panel  bottom-right button (dev builds or ?dev=1) — links to every reachable state and
//                 overrides the next lookup/sign outcome.
//   Address rules paste-driven outcomes, so states are reachable with nothing but an address:
//                 last hex char 0/1 → role not found
//                 last hex char 2/3 → two roles found
//                 last hex char c/d → sign fails (signature error)
//                 last hex char e/f → sign fails (already claimed)
//                 anything else     → one role found (the flow's own role), sign succeeds

export type RoleId = "pastZkMoneyUser" | "aztecSaleParticipant"

export interface WaitlistUser {
  /** X handle without the @. */
  handle: string
  /** Payment tag, derived from the handle: `<handle>.zk.money`. */
  tag: string
  avatarUrl: string
}

export interface QueueStatus {
  position: number
  /** Spots gained today ("You moved up +X spots today!"). */
  movedUpToday: number
  estimatedWaitDays: number
}

export interface LandingStats {
  /** Rolling 24h count of X OAuth join completions (NOT a daily snapshot — ULT-560). */
  joinedLast24h: number
}

export type RoleLookupResult =
  | { status: "notFound" }
  /** `roles` is priority-ordered: pastZkMoneyUser always before aztecSaleParticipant. */
  | { status: "found"; roles: RoleId[] }

export type SignResult =
  | { status: "verified"; roles: RoleId[] }
  | { status: "alreadyClaimed" }
  | { status: "failed" }

export interface ReferralStats {
  joinedCount: number
}

/** The backend contract. Subscriptions push live values (queue position, rolling 24h counter). */
export interface WaitlistApi {
  getLandingStats(): LandingStats
  subscribeLandingStats(cb: (stats: LandingStats) => void): () => void
  /** Real impl: native X OAuth redirect + server callback. Mock resolves immediately. */
  beginXOAuth(): Promise<WaitlistUser>
  getQueueStatus(): QueueStatus
  subscribeQueueStatus(cb: (status: QueueStatus) => void): () => void
  /** Claim status is NOT knowable here — the nullifier check only runs against a signature (ULT-563). */
  lookupRoles(address: string): Promise<RoleLookupResult>
  signToVerify(source: { address: string } | { wallet: string }, roles: RoleId[]): Promise<SignResult>
  getReferralStats(): ReferralStats
  /** Real impl: store on the user record server-side. */
  addNotificationEmail(email: string): Promise<void>
  /** Wraps the native browser push-permission prompt. */
  enablePushNotifications(): Promise<NotificationPermission>
}

const params = new URLSearchParams(window.location.search)

export const devOverrides = {
  screen: params.get("screen"),
  handle: params.get("handle") ?? "honktheg00se",
  zkVerified: params.get("zk") === "verified",
  aztecVerified: params.get("aztec") === "verified",
  shareCompleted: params.get("share") === "completed",
  joinedCount: params.get("joined") ? Number(params.get("joined")) : null,
  notif: params.get("notif"),
  devPanel: import.meta.env.DEV || params.get("dev") === "1",
  /** States-panel override for the next lookup/sign call; wins over the address rules. */
  nextLookup: null as null | "notFound" | "one" | "two",
  nextSign: null as null | "verified" | "alreadyClaimed" | "failed",
}

const user: WaitlistUser = {
  handle: devOverrides.handle,
  tag: `${devOverrides.handle}.zk.money`,
  avatarUrl: new URL("../assets/avatar-goose.webp", import.meta.url).href,
}

let landingStats: LandingStats = { joinedLast24h: 1200 }
let queueStatus: QueueStatus = { position: 4032, movedUpToday: 241, estimatedWaitDays: 4 }
const referralStats: ReferralStats = { joinedCount: devOverrides.joinedCount ?? 0 }

type Listener<T> = (value: T) => void

function makeChannel<T>(get: () => T) {
  const listeners = new Set<Listener<T>>()
  return {
    subscribe(cb: Listener<T>) {
      listeners.add(cb)
      cb(get())
      return () => listeners.delete(cb)
    },
    emit() {
      for (const cb of listeners) cb(get())
    },
  }
}

const landingChannel = makeChannel(() => landingStats)
const queueChannel = makeChannel(() => queueStatus)

// Live-value simulation: the 24h counter creeps up and the queue position improves, so "live, not
// static" is visible in testing.
setInterval(() => {
  landingStats = { joinedLast24h: landingStats.joinedLast24h + Math.floor(Math.random() * 3) }
  landingChannel.emit()
}, 4000)
setInterval(() => {
  queueStatus = {
    position: Math.max(1, queueStatus.position - Math.floor(Math.random() * 4)),
    movedUpToday: queueStatus.movedUpToday + Math.floor(Math.random() * 4),
    estimatedWaitDays: queueStatus.estimatedWaitDays,
  }
  queueChannel.emit()
}, 6000)

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function lookupFromAddress(address: string, flowRole: RoleId): RoleLookupResult {
  if (devOverrides.nextLookup) {
    const forced = devOverrides.nextLookup
    devOverrides.nextLookup = null
    if (forced === "notFound") return { status: "notFound" }
    if (forced === "two") return { status: "found", roles: ["pastZkMoneyUser", "aztecSaleParticipant"] }
    return { status: "found", roles: [flowRole] }
  }
  const last = address.trim().toLowerCase().slice(-1)
  if (last === "0" || last === "1") return { status: "notFound" }
  if (last === "2" || last === "3") return { status: "found", roles: ["pastZkMoneyUser", "aztecSaleParticipant"] }
  return { status: "found", roles: [flowRole] }
}

function signFromAddress(address: string, roles: RoleId[]): SignResult {
  if (devOverrides.nextSign) {
    const forced = devOverrides.nextSign
    devOverrides.nextSign = null
    if (forced === "alreadyClaimed") return { status: "alreadyClaimed" }
    if (forced === "failed") return { status: "failed" }
    return { status: "verified", roles }
  }
  const last = address.trim().toLowerCase().slice(-1)
  if (last === "c" || last === "d") return { status: "failed" }
  if (last === "e" || last === "f") return { status: "alreadyClaimed" }
  return { status: "verified", roles }
}

/** The active flow's role, set by the verify flow before lookups so address rules can default to it. */
export let activeFlowRole: RoleId = "pastZkMoneyUser"
export function setActiveFlowRole(role: RoleId) {
  activeFlowRole = role
}

export const api: WaitlistApi = {
  getLandingStats: () => landingStats,
  subscribeLandingStats: (cb) => landingChannel.subscribe(cb),
  beginXOAuth: async () => {
    await delay(600)
    return user
  },
  getQueueStatus: () => queueStatus,
  subscribeQueueStatus: (cb) => queueChannel.subscribe(cb),
  lookupRoles: async (address) => {
    await delay(700)
    return lookupFromAddress(address, activeFlowRole)
  },
  signToVerify: async (source, roles) => {
    await delay(1600)
    return signFromAddress("address" in source ? source.address : "", roles)
  },
  getReferralStats: () => referralStats,
  addNotificationEmail: async () => {
    await delay(500)
  },
  enablePushNotifications: async () => {
    if (!("Notification" in window)) return "denied"
    return Notification.requestPermission()
  },
}

export const mockUser = user
