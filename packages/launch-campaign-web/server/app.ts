import { type App, type EventHandler, createApp, createRouter, defineEventHandler } from "h3"
import type { Auth, CampaignContext } from "./auth"
import { getServerContext } from "./auth"
import type { Db } from "./db"
import { eligibilityClaimPost, eligibilityClaimsGet, eligibilityTreeGet } from "./eligibility"
import {
  actionPost,
  authCatchall,
  inviteInfoGet,
  invitesMineGet,
  inviteVisitGet,
  meGet,
  ogImageGet,
  pushPublicKeyGet,
  pushSubscribePost,
  rewardsGet,
} from "./handlers"

// The backend's route table, served by the Vercel function (api/index.ts;
// `vercel dev` locally) and mounted directly in tests. Add new API routes
// here with their handler in server/handlers.ts (eligibility ones in
// server/eligibility.ts). /invite/:code is the one non-/api route: the
// public invite landing page, funneled to the function by a vercel.json
// rewrite (and by the edge middleware for the dedicated invite domain,
// whose rewrite destination restores to /api/invite-visit/:code).
export const apiRoutes: { method?: "get" | "post"; route: string; handler: EventHandler }[] = [
  { route: "/api/auth/**", handler: authCatchall },
  { method: "get", route: "/api/me", handler: meGet },
  { method: "get", route: "/api/eligibility/tree", handler: eligibilityTreeGet },
  { method: "get", route: "/api/eligibility/claims", handler: eligibilityClaimsGet },
  { method: "post", route: "/api/eligibility/claim", handler: eligibilityClaimPost },
  { method: "get", route: "/api/invites/mine", handler: invitesMineGet },
  { method: "get", route: "/api/invites/:code", handler: inviteInfoGet },
  { method: "get", route: "/api/rewards", handler: rewardsGet },
  { method: "post", route: "/api/actions/:action", handler: actionPost },
  { method: "get", route: "/api/push/public-key", handler: pushPublicKeyGet },
  { method: "post", route: "/api/push/subscriptions", handler: pushSubscribePost },
  { method: "get", route: "/invite/:code", handler: inviteVisitGet },
  { method: "get", route: "/api/invite-visit/:code", handler: inviteVisitGet },
  { method: "get", route: "/api/og-images/**", handler: ogImageGet },
]

const CAMPAIGN_DEFAULTS: CampaignContext = {
  siteUrl: "http://localhost:3000",
  inviteBaseUrl: "http://localhost:3000/invite",
  inviteCookieDomain: undefined,
  og: null,
  ogImagesDir: null,
  pushPublicKey: null,
}

export function createApiApp(auth: Auth, db: Db, campaign?: Partial<CampaignContext>): App {
  const campaignContext: CampaignContext = { ...CAMPAIGN_DEFAULTS, ...campaign }
  const router = createRouter()
  for (const { method, route, handler } of apiRoutes) {
    if (method) router[method](route, handler)
    else router.use(route, handler)
  }
  const app = createApp()
  app.use(
    defineEventHandler((event) => {
      event.context.auth = auth
      event.context.db = db
      event.context.campaign = campaignContext
    }),
  )
  app.use(router)
  return app
}

let appPromise: Promise<App> | undefined

export function getApp(): Promise<App> {
  return (appPromise ??= getServerContext().then(({ auth, db, campaign }) =>
    createApiApp(auth, db, campaign),
  ))
}
