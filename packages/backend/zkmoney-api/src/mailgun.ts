/**
 * Minimal Mailgun Messages API sender for the /feedback relay — bare fetch, no SDK dependency.
 * Optional feature: any of the three vars absent (or still the "REPLACE" seeding sentinel) resolves
 * to undefined and the feedback route answers 503 instead of silently dropping submissions.
 */

export interface Mailer {
  send(subject: string, text: string): Promise<boolean>
}

function configured(value: string | undefined): string | undefined {
  return value && value !== "REPLACE" ? value : undefined
}

export function resolveMailer(env: NodeJS.ProcessEnv = process.env): Mailer | undefined {
  const apiKey = configured(env.MAILGUN_API_KEY)
  const domain = configured(env.MAILGUN_DOMAIN)
  const to = configured(env.FEEDBACK_EMAIL_TO)
  if (!apiKey || !domain || !to) return undefined

  // EU-hosted Mailgun domains need MAILGUN_API_BASE=https://api.eu.mailgun.net
  const base = configured(env.MAILGUN_API_BASE) ?? "https://api.mailgun.net"
  const url = `${base}/v3/${domain}/messages`
  const auth = `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}`
  const from = `zk.money <feedback@${domain}>`

  return {
    async send(subject, text) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { authorization: auth, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ from, to, subject, text }),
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
