/**
 * The auth lane's surface for the rest of the service.
 *
 * `getAccessToken` is the process-wide provider for a caller with no composition root of its own —
 * the standalone scan runner. The HTTP service builds its own GmailTokenService against its own
 * pool and passes it down; only one of the two runs in a given process, so the lazy singleton never
 * duplicates a pool that is already open.
 */

import { loadConfig } from "../config.js"
import { createPool } from "../db/pool.js"
import { GmailTokenService } from "./GmailTokenService.js"
import { GoogleOAuthClient } from "./googleOAuth.js"
import { PgTokenStore } from "./PgTokenStore.js"

let singleton: GmailTokenService | undefined

/** Built on first use, so importing this module needs no env. */
export function tokenService(): GmailTokenService {
  if (!singleton) {
    const config = loadConfig()
    singleton = new GmailTokenService(
      new GoogleOAuthClient(config.google),
      new PgTokenStore(createPool(), config.tokenEncryptionKey),
    )
  }
  return singleton
}

/** A Gmail access token for one tenant, refreshed as needed. Throws 401 when consent is gone. */
export function getAccessToken(tenantId: string): Promise<string> {
  return tokenService().accessToken(tenantId)
}

export { GmailTokenService } from "./GmailTokenService.js"
export { GoogleOAuthClient, OAuthError, ReauthRequiredError } from "./googleOAuth.js"
export { PgTokenStore } from "./PgTokenStore.js"
export { createAuthRouter } from "./router.js"
export type { AccessTokenProvider } from "./GmailTokenService.js"
export type { Connection, ConnectionSummary, TokenStore } from "./tokenStore.js"
