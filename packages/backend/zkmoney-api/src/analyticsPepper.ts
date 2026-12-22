export function resolveAnalyticsPepper(env: NodeJS.ProcessEnv = process.env): string {
  const pepper = env.ANALYTICS_PEPPER
  if (!pepper || pepper === "REPLACE" || pepper.length < 32) {
    throw new Error(
      "ANALYTICS_PEPPER is required, must not be the seeding sentinel, and must be at least 32 chars",
    )
  }
  return pepper
}

export function resolvePepperVersion(env: NodeJS.ProcessEnv = process.env): number {
  const parsed = parseInt(env.ANALYTICS_PEPPER_VERSION || "1", 10)
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1
}
