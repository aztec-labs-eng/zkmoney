/**
 * Minimal Mailgun Messages API sender for the reminder emails — bare fetch, no SDK, the
 * zkmoney-api /feedback pattern. Feature by presence: either var absent (or still the "REPLACE"
 * seeding sentinel) resolves to undefined and reminders enable without a confirmation send.
 */

export interface OutboundEmail {
  to: string
  subject: string
  text: string
  html: string
  /** Extra MIME headers (List-Unsubscribe and friends). */
  headers?: Record<string, string>
}

export interface EmailSender {
  send(email: OutboundEmail): Promise<boolean>
}

function configured(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed && trimmed !== "REPLACE" ? trimmed : undefined
}

export function resolveEmailSender(env: NodeJS.ProcessEnv = process.env): EmailSender | undefined {
  const apiKey = configured(env.MAILGUN_API_KEY)
  const domain = configured(env.MAILGUN_DOMAIN)
  if (!apiKey || !domain) return undefined

  // EU-hosted Mailgun domains need MAILGUN_API_BASE=https://api.eu.mailgun.net
  const base = configured(env.MAILGUN_API_BASE) ?? "https://api.mailgun.net"
  const url = `${base}/v3/${domain}/messages`
  const auth = `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}`
  const from = configured(env.REMINDER_EMAIL_FROM) ?? `zk.money <no-reply@${domain}>`

  return {
    async send({ to, subject, text, html, headers }) {
      const body = new URLSearchParams({ from, to, subject, text, html })
      for (const [name, value] of Object.entries(headers ?? {})) body.set(`h:${name}`, value)
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "authorization": auth, "content-type": "application/x-www-form-urlencoded" },
          body,
          signal: AbortSignal.timeout(10_000),
        })
        // Status only — the response body may echo message content.
        if (!res.ok) console.error(`[mailgun] send failed: ${res.status}`)
        return res.ok
      } catch (err) {
        console.error("[mailgun] send failed:", err instanceof Error ? err.message : err)
        return false
      }
    },
  }
}
