/**
 * Minimal Transak partner API client for the ramp routes — bare fetch, no SDK dependency. Sessions
 * need the API secret and a server IP Transak has whitelisted, so the wallet cannot mint them.
 * Optional feature: any required var absent (or still the "REPLACE" seeding sentinel) resolves to
 * undefined and the routes answer 503.
 */

const TIMEOUT_MS = 7_000
/** Refresh this long before Transak's expiry, so a token never dies mid-request. */
const TOKEN_MARGIN_MS = 60_000

/** What the wallet shows of an order. Transak's response also holds the user's personal data. */
export interface TransakOrder {
  status?: string
  autoExpiresAt?: string
  fiatAmount?: number
  fiatCurrency?: string
}

export interface Transak {
  /** A one-use widget URL bound to the browser's address, or undefined on failure. */
  widgetUrl(viewerIp: string): Promise<string | undefined>
  order(orderId: string): Promise<TransakOrder | undefined>
}

function configured(value: string | undefined): string | undefined {
  return value && value !== "REPLACE" ? value : undefined
}

/** Status and Transak's own message: the body of an order response may hold personal data. */
function logFailure(call: string, status: number, body: unknown): void {
  const { error } = (body ?? {}) as { error?: { message?: unknown } }
  const message = typeof error?.message === "string" ? `: ${error.message.slice(0, 200)}` : ""
  console.error(`[transak] ${call} failed: ${status}${message}`)
}

export function resolveTransak(env: NodeJS.ProcessEnv = process.env): Transak | undefined {
  const apiKey = configured(env.TRANSAK_API_KEY)
  const apiSecret = configured(env.TRANSAK_API_SECRET)
  const referrerDomain = configured(env.TRANSAK_REFERRER_DOMAIN)
  if (!apiKey || !apiSecret || !referrerDomain) return undefined

  const apiBase = configured(env.TRANSAK_API_BASE) ?? "https://api-stg.transak.com"
  const gatewayBase = configured(env.TRANSAK_GATEWAY_BASE) ?? "https://api-gateway-stg.transak.com"
  const json = { accept: "application/json", "content-type": "application/json" }

  let token: { accessToken: string; expiresAt: number } | undefined

  async function accessToken(): Promise<string | undefined> {
    if (token && token.expiresAt * 1000 > Date.now() + TOKEN_MARGIN_MS) return token.accessToken
    const res = await fetch(`${apiBase}/partners/api/v2/refresh-token`, {
      method: "POST",
      headers: { ...json, "api-secret": apiSecret! },
      body: JSON.stringify({ apiKey }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = (await res.json().catch(() => undefined)) as
      | { data?: { accessToken: string; expiresAt: number } }
      | undefined
    if (!res.ok || !body?.data?.accessToken) {
      logFailure("refresh-token", res.status, body)
      return undefined
    }
    token = body.data
    return token.accessToken
  }

  return {
    async widgetUrl(viewerIp) {
      try {
        const access = await accessToken()
        if (!access) return undefined
        const res = await fetch(`${gatewayBase}/api/v2/auth/session`, {
          method: "POST",
          headers: {
            ...json,
            "access-token": access,
            "x-api-key": apiKey!,
            "x-user-ip": viewerIp,
          },
          body: JSON.stringify({
            widgetParams: {
              apiKey,
              referrerDomain,
              productsAvailed: "SELL",
              network: "ethereum",
              // Transak staging sells ETH on Sepolia, not the deployment's DAI.
              cryptoCurrencyCode: "ETH",
              // A card payout: staging's EUR bank-transfer quote hangs the confirm screen.
              paymentMethod: "credit_debit_card",
              walletRedirection: true,
              partnerOrderId: crypto.randomUUID(),
            },
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        const body = (await res.json().catch(() => undefined)) as
          | { data?: { widgetUrl?: string } }
          | undefined
        if (res.ok && body?.data?.widgetUrl) return body.data.widgetUrl
        logFailure("auth/session", res.status, body)
        return undefined
      } catch (err) {
        console.error("[transak] auth/session failed:", err instanceof Error ? err.message : err)
        return undefined
      }
    },

    async order(orderId) {
      try {
        const access = await accessToken()
        if (!access) return undefined
        const res = await fetch(`${apiBase}/partners/api/v2/order/${orderId}`, {
          headers: { accept: "application/json", "access-token": access, "x-api-key": apiKey! },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        const body = (await res.json().catch(() => undefined)) as
          | { data?: TransakOrder }
          | undefined
        if (!res.ok || !body?.data) {
          logFailure("order", res.status, body)
          return undefined
        }
        const { status, autoExpiresAt, fiatAmount, fiatCurrency } = body.data
        return { status, autoExpiresAt, fiatAmount, fiatCurrency }
      } catch (err) {
        console.error("[transak] order failed:", err instanceof Error ? err.message : err)
        return undefined
      }
    },
  }
}
