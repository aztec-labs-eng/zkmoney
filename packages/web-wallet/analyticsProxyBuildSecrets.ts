// KEEP BOTH EMPTY IN GIT — the wallet's deploy script overwrites this file before `vercel build`,
// as it does basicAuthBuildSecrets.ts: a prebuilt deploy carries none of CI's shell env into the
// edge runtime's `process.env`. `process.env` still wins where set. Empty leaves the proxy off.

export const ANALYTICS_UPSTREAM = ""
export const ANALYTICS_INGEST_KEY = ""
