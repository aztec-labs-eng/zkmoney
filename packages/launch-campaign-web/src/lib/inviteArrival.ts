import { INVITE_COOKIE_MAX_AGE_SECONDS } from "../../lib/invite/constants"

/**
 * The invite code this page load arrived with (`?invite=`), kept after the address drops it. The
 * server's own invite cookie is `HttpOnly`, so script cannot always read the code back from there.
 */
let arrivalCode: string | null = null

/** The latest arrival, kept for as long as the server's cookie keeps it. */
const STORE_KEY = "lcw.invite-arrival"

export function rememberInviteArrival(code: string): void {
  arrivalCode = code
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ code, at: Date.now() }))
  } catch {
    // Best-effort: a later visit then carries only the code its own address brings.
  }
}

/** This page load's code: the one the sign-in request names. */
export function inviteArrivalCode(): string | null {
  return arrivalCode
}

/**
 * This load's code, else the latest one this browser arrived with while the server's cookie still
 * holds it: what a switch to another browser carries on a visit that came without one.
 */
export function rememberedInviteCode(): string | null {
  if (arrivalCode) return arrivalCode
  try {
    const stored = JSON.parse(localStorage.getItem(STORE_KEY) ?? "null") as {
      code?: unknown
      at?: unknown
    } | null
    if (typeof stored?.code !== "string" || typeof stored.at !== "number") return null
    return Date.now() - stored.at < INVITE_COOKIE_MAX_AGE_SECONDS * 1000 ? stored.code : null
  } catch {
    return null
  }
}

/** Test hook: tests reset the load's code and the stored one between cases. */
export function resetInviteArrivalForTests(): void {
  arrivalCode = null
  try {
    localStorage.removeItem(STORE_KEY)
  } catch {
    // No storage in this environment.
  }
}
