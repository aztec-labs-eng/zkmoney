/**
 * Google's OAuth endpoints for a WEB SERVER client: consent URL, code exchange, refresh, revoke.
 *
 * Raw fetch rather than googleapis — four form posts, and the Gmail lane picks its own client. The
 * flow is the confidential-client one (authorization code + client secret + PKCE, `access_type
 * =offline` for a refresh token), never the installed-app or device flavour.
 *
 * Nothing here logs a code, a token or the client secret.
 */

import type { GoogleOAuthConfig } from "../config.js"

export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke"

export class OAuthError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message)
    this.name = "OAuthError"
  }
}

/**
 * `invalid_grant`: the refresh token is dead — consent withdrawn, password changed, the grant went
 * six months unused, or the token was already revoked. Retrying never fixes it; only a fresh
 * consent does.
 */
export class ReauthRequiredError extends OAuthError {
  constructor(message: string) {
    super("invalid_grant", message)
    this.name = "ReauthRequiredError"
  }
}

export interface TokenGrant {
  accessToken: string
  expiresAtMs: number
  /** Returned only by the first exchange of an offline consent; refreshes omit it. */
  refreshToken?: string
  scopes: string[]
}

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  error?: string
  error_description?: string
}

export interface ConsentUrlParams {
  state: string
  codeChallenge: string
  /** Pre-fills the account chooser with the mailbox we expect. Not a guarantee of who consents. */
  loginHint?: string
}

export class GoogleOAuthClient {
  constructor(
    private readonly config: GoogleOAuthConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  consentUrl({ state, codeChallenge, loginHint }: ConsentUrlParams): string {
    const url = new URL(GOOGLE_AUTH_ENDPOINT)
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: "code",
      scope: this.config.scopes.join(" "),
      // offline + consent is the pair that yields a refresh token: without `prompt=consent` a
      // returning user re-grants with no refresh token at all and the connection dies in an hour.
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "false",
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      ...(loginHint ? { login_hint: loginHint } : {}),
    }).toString()
    return url.toString()
  }

  async exchangeCode(code: string, codeVerifier: string): Promise<TokenGrant> {
    return this.token({
      grant_type: "authorization_code",
      code,
      code_verifier: codeVerifier,
      redirect_uri: this.config.redirectUri,
    })
  }

  async refresh(refreshToken: string): Promise<TokenGrant> {
    return this.token({ grant_type: "refresh_token", refresh_token: refreshToken })
  }

  /** Revokes the grant at Google. Idempotent: an already-dead token answers 400 invalid_token. */
  async revoke(token: string): Promise<void> {
    const res = await this.fetchImpl(GOOGLE_REVOKE_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    })
    if (res.ok) return
    const body = (await res.json().catch(() => ({}))) as TokenResponse
    if (body.error === "invalid_token") return
    throw new OAuthError(
      body.error ?? `http_${res.status}`,
      body.error_description ?? "revoke failed",
    )
  }

  private async token(params: Record<string, string>): Promise<TokenGrant> {
    const res = await this.fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        ...params,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }).toString(),
    })
    const body = (await res.json().catch(() => ({}))) as TokenResponse
    if (!res.ok || body.error || !body.access_token) {
      const code = body.error ?? `http_${res.status}`
      const message = body.error_description ?? `token endpoint returned ${res.status}`
      if (code === "invalid_grant") throw new ReauthRequiredError(message)
      throw new OAuthError(code, message)
    }
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAtMs: Date.now() + (body.expires_in ?? 3600) * 1000,
      scopes: body.scope?.split(" ").filter(Boolean) ?? [],
    }
  }
}
