import { type App, type EventHandler, createApp, createRouter, defineEventHandler } from "h3"
import type { Auth } from "./auth"
import { getServerContext } from "./auth"
import type { Db } from "./db"
import { eligibilityClaimPost, eligibilityClaimsGet, eligibilityTreeGet } from "./eligibility"
import { authCatchall, inviteAcceptPost, inviteGet, meGet } from "./handlers"

// The backend's route table, served by the Vercel function (api/index.ts;
// `vercel dev` locally) and mounted directly in tests. Add new API routes
// here with their handler in server/handlers.ts (eligibility ones in
// server/eligibility.ts).
export const apiRoutes: { method?: "get" | "post"; route: string; handler: EventHandler }[] = [
  { route: "/api/auth/**", handler: authCatchall },
  { method: "get", route: "/api/me", handler: meGet },
  { method: "get", route: "/api/eligibility/tree", handler: eligibilityTreeGet },
  { method: "get", route: "/api/eligibility/claims", handler: eligibilityClaimsGet },
  { method: "post", route: "/api/eligibility/claim", handler: eligibilityClaimPost },
  { method: "get", route: "/api/invites/:token", handler: inviteGet },
  { method: "post", route: "/api/invites/:token/accept", handler: inviteAcceptPost },
]

export function createApiApp(auth: Auth, db: Db): App {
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
    }),
  )
  app.use(router)
  return app
}

let appPromise: Promise<App> | undefined

export function getApp(): Promise<App> {
  return (appPromise ??= getServerContext().then(({ auth, db }) => createApiApp(auth, db)))
}
