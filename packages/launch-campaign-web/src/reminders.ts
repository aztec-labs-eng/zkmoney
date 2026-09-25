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
/** Long enough for the wallet sign-in round trip; a later visit is not asked. */
const INTENT_MAX_AGE_MS = 15 * 60 * 1000

/**
 * Runs once pre-render. `?reminders=on` is the unsubscribe page's way back: it is kept for this
 * tab, so it survives the wallet sign-in round trip, and dropped from the address bar, so a reload
 * does not ask again.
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
