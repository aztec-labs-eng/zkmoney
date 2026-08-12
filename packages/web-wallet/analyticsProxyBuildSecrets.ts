// Build-time settings for the analytics ingest proxy, baked into the edge middleware bundle.
//
// KEEP BOTH EMPTY IN GIT — vercel-build-deploy.sh overwrites this file before `vercel build`, for
// the reason basicAuthBuildSecrets.ts carries: the edge runtime resolves `process.env` per request
// and a prebuilt deploy puts none of CI's shell env there. `process.env` still wins where set, so a
// project env var rotates either value without a rebuild.
//
// The key must never reach `static` — the deploy script asserts that. Empty leaves the proxy off.

export const ANALYTICS_UPSTREAM = ""
export const ANALYTICS_INGEST_KEY = ""
