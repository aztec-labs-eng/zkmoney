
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
        if (!res.ok) console.error(`[mailgun] send failed: ${res.status}`)
        return res.ok
      } catch (err) {
        console.error("[mailgun] send failed:", err instanceof Error ? err.message : err)
        return false
      }
    },
  }
}
