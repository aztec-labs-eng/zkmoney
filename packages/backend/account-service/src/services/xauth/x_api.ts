/**
 * The X OAuth 2.0 surface account-service depends on, behind an interface so the routes can be
 * exercised without reaching the network. Two calls: exchange an authorization code for a token,
 * then read the authenticated user's id + handle.
 *
 * The id is the Sybil anchor (stable; handles are mutable). The handle is the ONLY name an
 * x-session may claim: /domain/sign refuses a nameHash that isn't the session handle's
 * (DESIGN.md §3.5). `created_at` prices that anchor: session mint refuses accounts younger
 * than the configured floor.
 */

const X_TOKEN_URL = "https://api.x.com/2/oauth2/token"
const X_ME_URL = "https://api.x.com/2/users/me?user.fields=created_at"

export interface XIdentity {
  /** X's immutable numeric account id. */
  id: string
  /** The account's current handle (`username`), as X returns it. */
  handle: string
  /** Account creation time (ms epoch); absent when X omits or garbles `created_at`. */
  createdAtMs?: number
}

export interface XApi {
  /** Exchange an authorization code (PKCE) for an access token. Throws on rejection. */
  exchangeCode(code: string, codeVerifier: string): Promise<{ accessToken: string }>
  /** Read the account the token belongs to. Throws on rejection. */
  identify(accessToken: string): Promise<XIdentity>
}

export interface XApiConfig {
  clientId: string
  clientSecret: string
  redirectUri: string
  timeoutMs?: number
}

export class HttpXApi implements XApi {
  private readonly timeoutMs: number

  constructor(private readonly config: XApiConfig) {
    this.timeoutMs = config.timeoutMs ?? 10_000
  }

  private async fetchJson(url: string, init: RequestInit): Promise<unknown> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await fetch(url, { ...init, signal: controller.signal })
      if (!response.ok) {
        // Never surface X's body: it can echo the code/token back.
        throw new Error(`X API ${response.status}`)
      }
      return await response.json()
    } finally {
      clearTimeout(timer)
    }
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<{ accessToken: string }> {
    const basic = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString("base64")
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.config.redirectUri,
      code_verifier: codeVerifier,
    })
    const json = (await this.fetchJson(X_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basic}`,
      },
      body: body.toString(),
    })) as { access_token?: unknown }
    if (typeof json.access_token !== "string" || json.access_token.length === 0) {
      throw new Error("X token response carried no access_token")
    }
    return { accessToken: json.access_token }
  }

  async identify(accessToken: string): Promise<XIdentity> {
    const json = (await this.fetchJson(X_ME_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })) as { data?: { id?: unknown; username?: unknown; created_at?: unknown } }
    const id = json.data?.id
    const handle = json.data?.username
    if (typeof id !== "string" || id.length === 0) throw new Error("X /users/me carried no id")
    if (typeof handle !== "string" || handle.length === 0) {
      throw new Error("X /users/me carried no username")
    }
    const createdAt = json.data?.created_at
    const createdAtMs = typeof createdAt === "string" ? Date.parse(createdAt) : Number.NaN
    return { id, handle, ...(Number.isFinite(createdAtMs) ? { createdAtMs } : {}) }
  }
}
