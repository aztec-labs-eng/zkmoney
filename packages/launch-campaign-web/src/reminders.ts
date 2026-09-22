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
