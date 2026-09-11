/**
 * /auth — connect, inspect and revoke a tenant's Gmail mailbox.
 *
 * Everything but the callback is operator-only: these routes hand out and destroy access to a
 * customer's mail, and no end user ever calls them. The callback is Google's browser redirect, so
 * it authenticates itself with the signed state plus the flow cookie instead of the admin token.
 */

import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express"
import { timingSafeEqual } from "node:crypto"
import { z } from "zod"

import type { InvoiceScannerConfig } from "../config.js"
import { HttpError, respondHttpError } from "../httpError.js"
import type { GmailTokenService } from "./GmailTokenService.js"
import type { GoogleOAuthClient } from "./googleOAuth.js"
import {
  PKCE_COOKIE,
  STATE_TTL_SECONDS,
  parseCookies,
  readFlowCookie,
  startFlow,
  verifyState,
} from "./oauthState.js"

const callbackQuery = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
})

const tenantQuery = z.object({ tenant: z.string().min(1).max(128).optional() })
const revokeBody = z.object({ tenant: z.string().min(1).max(128).optional() })

function equalTokens(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** Bearer gate over the operator routes. A pass-through under IS_TEST_MODE, like every other gate here. */
export function adminGate(config: InvoiceScannerConfig): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (config.IS_TEST_MODE) return next()
    const presented = req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? ""
    if (!presented || !equalTokens(presented, config.adminToken)) {
      res.status(401).json({ error: "unauthorized" })
      return
    }
    next()
  }
}

export interface AuthRouterDeps {
  config: InvoiceScannerConfig
  oauth: GoogleOAuthClient
  tokens: GmailTokenService
}

export function createAuthRouter({ config, oauth, tokens }: AuthRouterDeps): Router {
  const router: Router = Router()
  const admin = adminGate(config)

  router.get("/google/start", admin, (req, res) => {
    try {
      const { tenant = config.mailbox.tenant } = tenantQuery.parse(req.query)
      const flow = startFlow(config.oauthStateSecret, tenant)
      res.setHeader(
        "set-cookie",
        [
          `${PKCE_COOKIE}=${flow.cookie}`,
          `Max-Age=${STATE_TTL_SECONDS}`,
          "Path=/auth",
          "HttpOnly",
          "SameSite=Lax",
          ...(config.IS_TEST_MODE ? [] : ["Secure"]),
        ].join("; "),
      )
      res.redirect(
        oauth.consentUrl({
          state: flow.state,
          codeChallenge: flow.codeChallenge,
          loginHint: config.mailbox.address,
        }),
      )
    } catch (err) {
      respondHttpError(res, err, "auth/start")
    }
  })

  // Both paths, because the redirect URI is registered once on the OAuth client and every
  // deployment inherits whichever spelling was used first.
  router.get(["/google/callback", "/callback"], async (req, res) => {
    try {
      const query = callbackQuery.parse(req.query)
      // The cookie dies with the flow either way: a failed consent must not leave a spendable one.
      res.setHeader("set-cookie", `${PKCE_COOKIE}=; Max-Age=0; Path=/auth; HttpOnly`)
      if (query.error) {
        throw new HttpError(400, `consent refused: ${query.error}`, {
          details: { reason: "consent_refused" },
        })
      }
      if (!query.code) throw new HttpError(400, "callback carried no code")

      const state = verifyState(config.oauthStateSecret, query.state)
      const cookie = readFlowCookie(
        config.oauthStateSecret,
        parseCookies(req.header("cookie"))[PKCE_COOKIE],
      )
      // The nonce match is what proves this browser started the flow; the signature alone does not.
      if (cookie.nonce !== state.nonce) throw new HttpError(400, "flow cookie does not match state")

      const summary = await tokens.connect({
        tenant: state.tenant,
        mailbox: config.mailbox.address,
        code: query.code,
        codeVerifier: cookie.codeVerifier,
      })
      res.json({ status: "connected", ...summary })
    } catch (err) {
      respondHttpError(res, err, "auth/callback")
    }
  })

  router.get("/status", admin, async (req, res) => {
    try {
      const { tenant } = tenantQuery.parse(req.query)
      if (tenant) {
        const summary = await tokens.status(tenant)
        res.json({ connections: summary ? [summary] : [] })
        return
      }
      res.json({ connections: await tokens.list() })
    } catch (err) {
      respondHttpError(res, err, "auth/status")
    }
  })

  router.post("/revoke", admin, async (req, res) => {
    try {
      const { tenant = config.mailbox.tenant } = revokeBody.parse(req.body ?? {})
      await tokens.revoke(tenant)
      res.json({ status: "revoked", tenant })
    } catch (err) {
      respondHttpError(res, err, "auth/revoke")
    }
  })

  return router
}
