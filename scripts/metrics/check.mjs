import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import {
  metricsEnvironment,
  validateWalletConfig,
  validateCampaignConfig,
  validateSeparation,
} from "./config.mjs"

function bundles(parameters, tier) {
  const read = (service) =>
    Object.fromEntries(
      parameters
        .filter((p) => p.Name.startsWith(`/obsidion/${tier}/${service}/`))
        .map((p) => [p.Name.split("/").at(-1), p.Value]),
    )
  return { api: { ...read("common"), ...read("zkmoney-api") }, proxy: read("web-wallet") }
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

function readCampaign(tier, wallet) {
  const region =
    process.env.METRICS_CAMPAIGN_AWS_REGION || (tier === "dev" ? "eu-west-2" : "us-east-1")
  const secret = aws(
    tier,
    ["secretsmanager", "get-secret-value", "--secret-id", `launch-campaign-api-${tier}`],
    region,
  )
  const lambda = aws(
    tier,
    ["lambda", "get-function-configuration", "--function-name", `launch-campaign-api-${tier}`],
    region,
  )
  return validateCampaignConfig(
    tier,
    {
      ...JSON.parse(secret.SecretString),
      ...lambda.Environment?.Variables,
    },
    wallet,
  )
}

try {
  const args = process.argv.slice(2)
  if (args.length === 2 && args[0] === "--ssm-stdin") {
    const tier = args[1]
    metricsEnvironment(tier)
    const { api, proxy } = bundles(JSON.parse(readFileSync(0, "utf8")), tier)
    const target = validateWalletConfig(tier, api, proxy, {
      allowMissingDatabase: true,
      allowMissingProxy: true,
    })
    console.log(
      `${tier}: metrics configuration checked; proxy ${
        target.proxyConfigured ? "checked" : "deferred (not configured)"
      }`,
    )
  } else if (args.length === 0 || (args.length === 1 && args[0] === "--require-forwarding")) {
    const staging = readWallet("staging")
    const production = readWallet("prod")
    validateSeparation(staging, production)
    const stagingCampaign = readCampaign("staging", staging)
    const productionCampaign = readCampaign("prod", production)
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
        }; project ${target.posthog.projectId || "ID not configured"}`,
      )
    }
    console.log("Campaign destinations checked: dev/staging → staging; prod → production")
  } else throw new Error("Usage: pnpm metrics:check [--require-forwarding]")
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
