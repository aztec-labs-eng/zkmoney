// Vercel deploys only the static Vite front end; the whole backend runs on AWS
// (iac/launch-campaign). The external rewrites below proxy /api/* and the invite landing page to
// the API's custom domain, so the browser stays on one origin (cookies, OAuth callback, basic
// auth all unchanged). CAMPAIGN_API_ORIGIN is a per-environment Vercel project env var, read
// here at `vercel build` time.
import { routes, type VercelConfig } from "@vercel/config/v1"

const apiOrigin = process.env.CAMPAIGN_API_ORIGIN?.trim().replace(/\/$/, "")
if (!apiOrigin) {
  throw new Error(
    "CAMPAIGN_API_ORIGIN is not set for this environment; set it to the AWS API origin " +
      "(https://<api_domain>, see iac/launch-campaign) in the Vercel project settings.",
  )
}

// PR previews deploy a bundle prebuilt by CI — Vercel Pages; the deploy workflow sets
// LCW_PREBUILT_BUNDLE so `vercel build` executes nothing (a buildCommand is executable code that
// would otherwise run with the deploy token in scope).
const prebuilt = process.env.LCW_PREBUILT_BUNDLE === "true"

export const config: VercelConfig = {
  framework: "vite",
  buildCommand: prebuilt ? "echo bundle supplied by the CI — Vercel Pages run" : "pnpm build",
  installCommand: "",
  outputDirectory: "dist",
  rewrites: [
    routes.rewrite("/api/(.*)", `${apiOrigin}/api/$1`),
    routes.rewrite("/invite/(.*)", `${apiOrigin}/invite/$1`),
  ],
  headers: [
    {
      source: "/assets/(.*)",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    },
    {
      // The eligibility leaf hashes are named by the root they hash to, so a rotation is a new name.
      source: "/eligibility/(.*)",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    },
  ],
}
