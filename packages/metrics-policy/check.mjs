import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import {
  metricsEnvironment,
  validateWalletConfig,
  validateCampaignConfig,
  validateSeparation,
} from "./config.mjs"

function bundles(parameters, tier) {
  const prefix = process.env.TARGET_SSM_PREFIX || `/obsidion/${tier}`
  const read = (service) =>
    Object.fromEntries(
      parameters
        .filter((p) => p.Name.startsWith(`${prefix}/${service}/`))
        .map((p) => [p.Name.split("/").at(-1), p.Value]),
    )
  return { api: { ...read("common"), ...read("zkmoney-api") }, proxy: read("web-wallet") }
}

function databaseConfig(values) {
  const names = [
    "DATABASE_URL",
    "DATABASE_CONNECTION_MODE",
    "DATABASE_PROXY_HOST",
    "DATABASE_PROXY_DATABASE",
    "DATABASE_PROXY_PORT",
  ]
  return Object.fromEntries(
    names.filter((name) => values[name] !== undefined).map((name) => [name, values[name]]),
  )
}

function aws(tier, args, region = process.env.AWS_REGION || "eu-west-2") {
  const profile = process.env[`METRICS_AWS_PROFILE_${tier.toUpperCase()}`] || `zkmoney-${tier}`
  try {
    return JSON.parse(
      execFileSync("aws", ["--profile", profile, "--region", region, ...args, "--output", "json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 8 * 1024 * 1024,
      }),
    )
  } catch {
    throw new Error(
      `AWS read failed for ${tier}; check profile ${profile} and its read permissions`,
    )
  }
}

function readWallet(tier) {
  const result = aws(tier, [
    "ssm",
    "get-parameters-by-path",
    "--path",
    `/obsidion/${tier}/`,
    "--recursive",
    "--with-decryption",
  ])
  const { api, proxy } = bundles(result.Parameters, tier)
  return validateWalletConfig(tier, api, proxy)
}

function readCampaign(tier, wallet, { preProvisionProdFacts = false } = {}) {
  const region =
    process.env.METRICS_CAMPAIGN_AWS_REGION || (tier === "dev" ? "eu-west-2" : "us-east-1")
  const hosted = tier !== "dev"
  const useApi = !hosted || (tier === "prod" && preProvisionProdFacts)
  const lambda = aws(
    tier,
    [
      "lambda",
      "get-function-configuration",
      "--function-name",
      `launch-campaign-${useApi ? "api" : "facts"}-${tier}`,
    ],
    region,
  )
  const variables = lambda.Environment?.Variables || {}
  if (
    hosted &&
    !useApi &&
    (variables.CAMPAIGN_ENV !== tier || variables.FACTS_SSM_REGION !== "eu-west-2")
  ) {
    throw new Error(`${tier} facts worker must read its tier from eu-west-2 SSM`)
  }
  let secret = {}
  if (
    useApi ||
    ((variables.DATABASE_CONNECTION_MODE || "direct") === "direct" && !variables.DATABASE_URL)
  ) {
    const secretId = useApi ? `launch-campaign-api-${tier}` : variables.CAMPAIGN_SECRETS_ARN
    if (!secretId) throw new Error(`${tier} facts worker has no database secret`)
    const response = aws(
      tier,
      ["secretsmanager", "get-secret-value", "--secret-id", secretId],
      region,
    )
    let values
    try {
      values = JSON.parse(response.SecretString)
    } catch {
      throw new Error(`${tier} campaign secret is not valid JSON`)
    }
    secret = useApi ? values : { DATABASE_URL: values.DATABASE_URL }
  }
  let posthog = {}
  if (hosted) {
    const selected = tier === "prod" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
    const prefix = `/obsidion/${tier}/zkmoney-api/`
    const names = [
      `${selected}_API_KEY`,
      `${selected}_PROJECT_ID`,
      `${selected}_HOST`,
      "POSTHOG_HOST",
    ]
    const response = aws(
      tier,
      [
        "ssm",
        "get-parameters",
        "--names",
        ...names.map((name) => `${prefix}${name}`),
        "--with-decryption",
      ],
      "eu-west-2",
    )
    posthog = Object.fromEntries(
      (response.Parameters || []).map((parameter) => [
        parameter.Name.slice(prefix.length),
        parameter.Value,
      ]),
    )
  }
  const campaign = hosted
    ? { ...databaseConfig(secret), ...databaseConfig(variables), ...posthog }
    : { ...secret, ...variables }
  return validateCampaignConfig(tier, campaign, wallet)
}

try {
  const args = process.argv.slice(2)
  if (args.length === 2 && args[0] === "--ssm-stdin") {
    const tier = args[1]
    metricsEnvironment(tier)
    const { api, proxy } = bundles(JSON.parse(readFileSync(0, "utf8")), tier)
    const target = validateWalletConfig(tier, api, proxy, {
      allowMissingDatabase: true,
      expectedUsageUrl: process.env.TARGET_DEPLOYMENT
        ? `https://api.${process.env.TARGET_DEPLOYMENT}.plyg.zk.money/v1/usage`
        : undefined,
      allowMissingProxy: true,
    })
    console.log(
      `${tier}: metrics configuration checked; proxy ${
        target.proxyConfigured ? "checked" : "deferred (not configured)"
      }; error reports to ${target.sentry ? "Sentry" : "Postgres"}`,
    )
  } else if (
    args.length === 0 ||
    (args.length === 1 && args[0] === "--require-forwarding") ||
    (args.length === 2 &&
      args[0] === "--require-forwarding" &&
      args[1] === "--pre-provision-prod-facts")
  ) {
    const preProvisionProdFacts = args[1] === "--pre-provision-prod-facts"
    const staging = readWallet("staging")
    const production = readWallet("prod")
    validateSeparation(staging, production)
    const stagingCampaign = readCampaign("staging", staging)
    const productionCampaign = readCampaign("prod", production, { preProvisionProdFacts })
    const devCampaign = readCampaign("dev", staging)
    if ([stagingCampaign.database, devCampaign.database].includes(productionCampaign.database)) {
      throw new Error("Production campaign must use a separate database")
    }
    if (
      args[0] &&
      (!staging.posthog.key ||
        !production.posthog.key ||
        !stagingCampaign.posthog.key ||
        !productionCampaign.posthog.key)
    ) {
      throw new Error("Both PostHog destinations must be enabled before release")
    }
    for (const target of [staging, production]) {
      console.log(
        `${target.environment}: database and proxy configuration checked; PostHog ${
          target.posthog.key ? "enabled" : "disabled"
        }; project ${target.posthog.projectId || "ID not configured"}; error reports to ${
          target.sentry ? "Sentry" : "Postgres"
        }`,
      )
    }
    console.log(
      `Campaign destinations checked: dev/staging → staging; prod → production${
        preProvisionProdFacts ? " (production worker not yet provisioned)" : ""
      }`,
    )
  } else
    throw new Error("Usage: pnpm metrics:check [--require-forwarding [--pre-provision-prod-facts]]")
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
