/** Deployment identity selects the project. The legacy key belongs to staging history. */
export function posthogDestination(env: NodeJS.ProcessEnv) {
  const tier = env.OBSIDION_TIER ?? "dev"
  if (!["dev", "staging", "prod"].includes(tier)) {
    throw new Error("OBSIDION_TIER must be dev, staging, or prod")
  }
  const environment = tier === "prod" ? "production" : "staging"
  const stagingKey = env.POSTHOG_STAGING_API_KEY?.trim() || env.POSTHOG_API_KEY?.trim()
  const productionKey = env.POSTHOG_PRODUCTION_API_KEY?.trim()
  if (
    productionKey &&
    [env.POSTHOG_API_KEY?.trim(), env.POSTHOG_STAGING_API_KEY?.trim()].includes(productionKey)
  ) {
    throw new Error("Staging and production PostHog keys must differ")
  }
  const prefix = environment === "production" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  const apiKey = environment === "production" ? productionKey : stagingKey
  if (!apiKey) return null
  let notBefore: string | undefined
  if (environment === "production") {
    const since = env.POSTHOG_PRODUCTION_SINCE ?? ""
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(since) ||
      !Number.isFinite(Date.parse(since))
    ) {
      throw new Error("POSTHOG_PRODUCTION_SINCE must be a UTC ISO timestamp")
    }
    notBefore = new Date(since).toISOString()
  }
  return {
    environment: environment as "staging" | "production",
    notBefore,
    apiKey,
    host: (
      env[`${prefix}_HOST`]?.trim() ||
      env.POSTHOG_HOST?.trim() ||
      "https://us.i.posthog.com"
    ).replace(/\/$/, ""),
  }
}

export function parseSeedArgs(argv: string[]) {
  let environment: "staging" | "production" | undefined
  let dry = false
  let prune = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue
    if (arg === "--dry") dry = true
    else if (arg === "--prune") prune = true
    else if (arg === "--env" && !environment) {
      const value = argv[++i]
      if (value !== "staging" && value !== "production") {
        throw new Error("--env must be staging or production")
      }
      environment = value
    } else throw new Error(`Unknown or repeated argument: ${arg}`)
  }
  if (!environment) throw new Error("--env staging|production is required")
  return { environment, dry, prune }
}

export function seedDestination(environment: "staging" | "production", env: NodeJS.ProcessEnv) {
  const stagingId = env.POSTHOG_STAGING_PROJECT_ID?.trim() || env.POSTHOG_PROJECT_ID?.trim()
  const productionId = env.POSTHOG_PRODUCTION_PROJECT_ID?.trim()
  if (
    productionId &&
    [env.POSTHOG_PROJECT_ID?.trim(), env.POSTHOG_STAGING_PROJECT_ID?.trim()].includes(productionId)
  ) {
    throw new Error("Staging and production PostHog project IDs must differ")
  }
  const prefix = environment === "production" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  const projectId = environment === "production" ? productionId : stagingId
  if (!projectId || !/^\d+$/.test(projectId)) {
    throw new Error(`${prefix}_PROJECT_ID must be a numeric project ID`)
  }
  const apiKey = env[`${prefix}_PERSONAL_API_KEY`]?.trim() || env.POSTHOG_PERSONAL_API_KEY?.trim()
  if (!apiKey) throw new Error("POSTHOG_PERSONAL_API_KEY is required for dashboard seeding")
  const host = (
    env[`${prefix}_API_HOST`]?.trim() ||
    env.POSTHOG_API_HOST?.trim() ||
    "https://us.posthog.com"
  ).replace(/\/$/, "")
  return { projectId, apiKey, host }
}
