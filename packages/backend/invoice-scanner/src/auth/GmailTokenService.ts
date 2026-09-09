/**
 * Gmail connections: finish a consent flow, hand out access tokens, revoke.
 *
 * A refresh token here reads a customer's entire accounts-payable mailbox, for as long as nobody
 * revokes it, and it does not expire on its own — it is by far the largest credential this service
 * holds, and one row is one whole business's mail. So it is encrypted at rest under a key that
 * lives in config and never in the database, never logged, never returned over HTTP, and dropped
 * outright the moment Google says the grant is dead. Access tokens stay in memory: an hour of
 * exposure beats a second copy of the long-lived one.
 *
 * The scanner consumes only `accessToken(tenant)`.
 */

import { HttpError } from "../httpError.js"
import { GMAIL_READONLY_SCOPE } from "../config.js"
import { ReauthRequiredError, type GoogleOAuthClient } from "./googleOAuth.js"
import type { ConnectionSummary, TokenStore } from "./tokenStore.js"

/** Refresh this far before expiry, so a token cannot die mid-scan. */
const REFRESH_SKEW_MS = 120_000

export interface AccessTokenProvider {
  accessToken(tenant: string): Promise<string>
}

interface CachedToken {
  token: string
  expiresAtMs: number
}

export class GmailTokenService implements AccessTokenProvider {
  private readonly cache = new Map<string, CachedToken>()
  /** One refresh per tenant in flight; a scan pass asking twice must not spend two grants. */
  private readonly inflight = new Map<string, Promise<string>>()

  constructor(private readonly oauth: GoogleOAuthClient, private readonly store: TokenStore) {}

  /** Exchanges the callback's code and stores the connection. */
  async connect(input: {
    tenant: string
    mailbox: string
    code: string
    codeVerifier: string
  }): Promise<ConnectionSummary> {
    const grant = await this.oauth.exchangeCode(input.code, input.codeVerifier)
    if (!grant.scopes.includes(GMAIL_READONLY_SCOPE)) {
      throw new HttpError(400, "consent did not grant gmail.readonly", {
        details: { reason: "scope_not_granted" },
      })
    }
    if (!grant.refreshToken) {
      // Every consent URL this service builds asks for one, so its absence means the grant is
      // already held elsewhere and this connection would die in an hour.
      throw new HttpError(400, "consent returned no refresh token", {
        details: { reason: "no_refresh_token" },
      })
    }
    await this.store.save({
      tenant: input.tenant,
      mailbox: input.mailbox,
      scopes: grant.scopes,
      refreshToken: grant.refreshToken,
    })
    this.cache.set(input.tenant, { token: grant.accessToken, expiresAtMs: grant.expiresAtMs })
    const summary = await this.store.summary(input.tenant)
    if (!summary) throw new HttpError(500, "connection vanished after save")
    return summary
  }

  async accessToken(tenant: string): Promise<string> {
    const cached = this.cache.get(tenant)
    if (cached && cached.expiresAtMs - REFRESH_SKEW_MS > Date.now()) return cached.token

    const existing = this.inflight.get(tenant)
    if (existing) return existing

    const refresh = this.refresh(tenant).finally(() => this.inflight.delete(tenant))
    this.inflight.set(tenant, refresh)
    return refresh
  }

  private async refresh(tenant: string): Promise<string> {
    const connection = await this.store.get(tenant)
    if (!connection) {
      throw new HttpError(401, `no Gmail connection for tenant "${tenant}"`, {
        details: { reason: "not_connected" },
      })
    }
    try {
      const grant = await this.oauth.refresh(connection.refreshToken)
      this.cache.set(tenant, { token: grant.accessToken, expiresAtMs: grant.expiresAtMs })
      return grant.accessToken
    } catch (err) {
      if (err instanceof ReauthRequiredError) {
        this.cache.delete(tenant)
        await this.store.markRevoked(tenant, `invalid_grant: ${err.message}`)
        throw new HttpError(401, "Gmail consent is no longer valid — reconnect the mailbox", {
          details: { reason: "reauth_required" },
        })
      }
      throw err
    }
  }

  /** Revokes at Google first: a local-only forget would leave a live grant nobody can see. */
  async revoke(tenant: string): Promise<void> {
    const connection = await this.store.get(tenant)
    this.cache.delete(tenant)
    if (!connection) {
      throw new HttpError(404, `no Gmail connection for tenant "${tenant}"`, {
        details: { reason: "not_connected" },
      })
    }
    await this.oauth.revoke(connection.refreshToken)
    await this.store.markRevoked(tenant, "revoked by operator")
  }

  async status(tenant: string): Promise<ConnectionSummary | null> {
    return this.store.summary(tenant)
  }

  async list(): Promise<ConnectionSummary[]> {
    return this.store.list()
  }
}
