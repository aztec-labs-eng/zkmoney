import { claimLinkHandoffUrl } from "./registration/handoff"
import { isBareTag } from "./tagShape"

/**
 * Turns reminder emails on for the signed-in user's reservation (ULT-1048); the backend sends the
 * confirmation email. The browser's IANA zone rides along so the emails quote the reservation
 * deadline in the user's local time (UTC otherwise).
 */
export async function enableReminderEmails(): Promise<void> {
  let timezone: string | null = null
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? null
  } catch {
    // UTC fallback is the backend's default.
  }
  const res = await fetch("/api/reminders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ timezone }),
  })
  if (!res.ok) throw new Error(`enabling reminders failed: ${res.status}`)
}

/** The contact address the signed-in user saved; null when there is none or it cannot be read. */
export async function fetchReminderContact(): Promise<string | null> {
  try {
    const res = await fetch("/api/reminders", { headers: { accept: "application/json" } })
    if (!res.ok) return null
    const { contactEmail } = (await res.json()) as { contactEmail?: unknown }
    return typeof contactEmail === "string" ? contactEmail : null
  } catch {
    return null
  }
}

const INTENT_KEY = "lcw.reminders-on"
/** Bounds the intent to this arrival; a later visit is not asked. */
const INTENT_MAX_AGE_MS = 15 * 60 * 1000

/**
 * Runs once pre-render. `?reminders=on` is the unsubscribe page's way back for a browser that holds
 * the campaign session: it is kept for this tab until the reservation shows, and dropped from the
 * address bar, so a reload does not ask again. A campaign Sign in opens the wallet and never comes
 * back, so without a session the intent opens nothing.
 */
export function captureRemindersIntent(): void {
  const url = new URL(window.location.href)
  if (url.searchParams.get("reminders") !== "on") return
  try {
    sessionStorage.setItem(INTENT_KEY, String(Date.now()))
  } catch {
    // Without storage the reminder options stay one tap away on the deadline pill.
  }
  url.searchParams.delete("reminders")
  window.history.replaceState(null, "", url)
}

/** True once per `?reminders=on` arrival: reading clears it. */
export function takeRemindersIntent(): boolean {
  try {
    const at = Number(sessionStorage.getItem(INTENT_KEY))
    sessionStorage.removeItem(INTENT_KEY)
    return at > 0 && Date.now() - at <= INTENT_MAX_AGE_MS
  } catch {
    return false
  }
}

/** The tag a reminder email's claim link names (`?claim=<tag>`); null unless it is a bare tag. */
export function claimLinkTag(): string | null {
  const tag = new URLSearchParams(window.location.search).get("claim")?.trim().toLowerCase()
  return tag && isBareTag(tag) ? tag : null
}

/**
 * A claim link opened without the campaign session for its tag. Claiming is the wallet's, so the
 * tag goes to the wallet, where the passkey the user picks and the claim server decide. A plain
 * navigation, not `openWalletHandoff`, whose sealed keys are this page's passkey's. The link leaves
 * history first, so Back from the wallet lands on the site instead of handing over again.
 */
export function handOverClaimLink(tag: string): void {
  const url = new URL(window.location.href)
  url.searchParams.delete("claim")
  window.history.replaceState(null, "", url)
  window.location.assign(claimLinkHandoffUrl(tag))
}
