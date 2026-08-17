/**
 * Pepper resolution for the paylink funnel's join key, kept out of app.ts so it can be tested
 * without pulling the app's workspace dependencies.
 */

/**
 * Fail closed. A missing, sentinel, or guessable pepper lets anyone holding a link fragment
 * recompute that link's stored pid from its tagging public key — the join the server-side stage
 * exists to break.
 */
export function resolveAnalyticsPepper(env: NodeJS.ProcessEnv = process.env): string {
  const pepper = env.ANALYTICS_PEPPER
  if (!pepper || pepper === "REPLACE" || pepper.length < 32) {
    throw new Error(
      "ANALYTICS_PEPPER is required, must not be the seeding sentinel, and must be at least 32 chars",
    )
  }
  return pepper
}

/** Stamped on every row so a rotation partitions history. Unset or malformed falls back to 1. */
export function resolvePepperVersion(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = parseInt(env.ANALYTICS_PEPPER_VERSION || "1", 10)
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1
}
