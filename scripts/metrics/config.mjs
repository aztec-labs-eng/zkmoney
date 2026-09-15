const usageUrls = {
  staging: "https://api.staging.zk.money/v1/usage",
  production: "https://api.zk.money/v1/usage",
}

export function metricsEnvironment(tier) {
  if (!["dev", "staging", "prod", "production"].includes(tier))
    throw new Error("Unknown metrics tier")
  return tier === "prod" || tier === "production" ? "production" : "staging"
}

export function posthogConfig(environment, values) {
  const prefix = environment === "production" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  const stagingKey = values.POSTHOG_STAGING_API_KEY?.trim()
  const productionKey = values.POSTHOG_PRODUCTION_API_KEY?.trim()
  if (productionKey && productionKey === stagingKey)
    throw new Error("PostHog project keys must differ")
  const key = environment === "production" ? productionKey : stagingKey
  const projectId = values[`${prefix}_PROJECT_ID`]?.trim()
  const host = (
    values[`${prefix}_HOST`]?.trim() ||
    values.POSTHOG_HOST?.trim() ||
    "https://us.i.posthog.com"
  ).replace(/\/$/, "")
  return { key, host, projectId }
}

function databaseIdentity(value, label, allowMissing) {
  if (allowMissing && (!value || value === "REPLACE")) return undefined
  try {
    const url = new URL(value)
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname ||
      url.pathname.length < 2
    )
      throw new Error()
    return `${url.hostname.toLowerCase()}:${url.port || "5432"}${url.pathname}`
  } catch {
    throw new Error(`${label} requires a valid Postgres DATABASE_URL`)
  }
}

/** Validate only known fields; callers never log the secret bundles. */
export function validateWalletConfig(
  tier,
  api,
  proxy,
  { allowMissingDatabase = false, allowMissingProxy = false } = {},
) {
  const environment = metricsEnvironment(tier)
  const proxyConfigured = proxy.PROXY_ROUTES !== undefined
  if (allowMissingProxy && !proxyConfigured) {
    if (!api.METRICS_KEY || api.METRICS_KEY.length < 32)
      throw new Error("API ingest key must contain at least 32 characters")
    return {
      environment,
      proxyConfigured,
      database: databaseIdentity(api.DATABASE_URL, "Wallet analytics", allowMissingDatabase),
      posthog: posthogConfig(environment, api),
      ingestKey: api.METRICS_KEY,
    }
  }
  let routes
  try {
    routes = JSON.parse(proxy.PROXY_ROUTES)
  } catch {
    throw new Error("Invalid web-wallet/PROXY_ROUTES")
  }
  const usage = routes.usage
  if (usage?.upstream?.replace(/\/$/, "") !== usageUrls[environment])
    throw new Error(`Usage proxy must target ${environment} Postgres ingest`)
  if (
    usage.headers?.["x-metrics-key"] !== "ZKMONEY_METRICS_KEY" ||
    !api.METRICS_KEY ||
    api.METRICS_KEY.length < 32 ||
    api.METRICS_KEY !== proxy.ZKMONEY_METRICS_KEY
  ) {
    throw new Error("Usage proxy and API ingest keys must match")
  }
  for (const path of ["/events", "/paylink-events", "/error-reports"]) {
    if (!usage.paths?.includes(path)) throw new Error(`Usage proxy is missing ${path}`)
  }
  return {
    environment,
    proxyConfigured,
    database: databaseIdentity(api.DATABASE_URL, "Wallet analytics", allowMissingDatabase),
    posthog: posthogConfig(environment, api),
    ingestKey: api.METRICS_KEY,
  }
}

export function validateCampaignConfig(tier, campaign, wallet) {
  const environment = metricsEnvironment(tier)
  const posthog = posthogConfig(environment, campaign)
  if (posthog.key && (posthog.key !== wallet.posthog.key || posthog.host !== wallet.posthog.host)) {
    throw new Error(`${tier} campaign and wallet must forward to the same PostHog project and host`)
  }
  if (
    posthog.projectId &&
    wallet.posthog.projectId &&
    posthog.projectId !== wallet.posthog.projectId
  ) {
    throw new Error(`${tier} campaign and wallet project IDs differ`)
  }
  const mode = campaign.DATABASE_CONNECTION_MODE || "direct"
  let databaseUrl = campaign.DATABASE_URL
  if (mode === "rds-proxy-iam") {
    const host = campaign.DATABASE_PROXY_HOST?.trim()
    const database = campaign.DATABASE_PROXY_DATABASE?.trim()
    const port = campaign.DATABASE_PROXY_PORT?.trim() || "5432"
    if (!host || !database || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      throw new Error(`${tier} campaign requires a valid RDS Proxy database destination`)
    }
    databaseUrl = `postgresql://${host}:${port}/${encodeURIComponent(database)}`
  } else if (mode !== "direct") {
    throw new Error(`${tier} campaign has an unknown database connection mode`)
  }
  return { database: databaseIdentity(databaseUrl, `${tier} campaign`, false), posthog }
}

export function validateSeparation(staging, production) {
  if (staging.database === production.database)
    throw new Error("Staging and production analytics databases must differ")
  if (staging.ingestKey === production.ingestKey)
    throw new Error("Staging and production ingest keys must differ")
  if (staging.posthog.key && staging.posthog.key === production.posthog.key)
    throw new Error("Staging and production PostHog keys must differ")
  if (staging.posthog.projectId && staging.posthog.projectId === production.posthog.projectId)
    throw new Error("Staging and production project IDs must differ")
}

/** Validate the worker's explicit SSM source without merging campaign-secret PostHog values. */
export function validateFactsWorkerConfig(tier, lambda, campaignSecret, ssmValues, wallet) {
  const values = lambda.Environment?.Variables || {}
  if (
    values.CAMPAIGN_ENV !== tier ||
    !values.FACTS_SSM_REGION?.trim() ||
    !values.CAMPAIGN_SECRETS_ARN?.trim()
  ) {
    throw new Error(
      `${tier} facts worker requires its own CAMPAIGN_ENV, CAMPAIGN_SECRETS_ARN, and explicit FACTS_SSM_REGION`,
    )
  }
  const posthog = posthogConfig(metricsEnvironment(tier), ssmValues)
  if (!posthog.key || !posthog.projectId) {
    throw new Error(`${tier} facts worker requires the selected SSM PostHog key and project ID`)
  }
  const database = Object.fromEntries(
    Object.entries({ ...campaignSecret, ...values }).filter(([key]) => !key.startsWith("POSTHOG_")),
  )
  const target = validateCampaignConfig(tier, { ...database, ...ssmValues }, wallet)
  return { ...target, ssmRegion: values.FACTS_SSM_REGION }
}
