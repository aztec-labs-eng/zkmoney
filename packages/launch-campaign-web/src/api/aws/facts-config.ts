import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm"
import type { FactsPosthogConfig } from "../posthog"

export async function readFactsConfig(
  env: NodeJS.ProcessEnv = process.env,
): Promise<FactsPosthogConfig & { projectId: string }> {
  const tier = env.CAMPAIGN_ENV
  if (tier !== "staging" && tier !== "prod" && tier !== "dev") {
    throw new Error("CAMPAIGN_ENV must be dev, staging, or prod")
  }
  const region = env.FACTS_SSM_REGION?.trim()
  if (!region) throw new Error("FACTS_SSM_REGION is required")
  const environment = tier === "prod" ? "production" : "staging"
  const prefix = `/obsidion/${tier === "prod" ? "prod" : "staging"}/zkmoney-api/`
  const selected = environment === "production" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  const names = [
    `${selected}_API_KEY`,
    `${selected}_HOST`,
    `${selected}_PROJECT_ID`,
    "POSTHOG_HOST",
  ]
  const client = new SSMClient({ region })
  try {
    const result = await client.send(
      new GetParametersCommand({
        Names: names.map((name) => prefix + name),
        WithDecryption: true,
      }),
    )
    const values = new Map(
      result.Parameters?.map((parameter) => [parameter.Name, parameter.Value?.trim()]),
    )
    const key = values.get(`${prefix}${selected}_API_KEY`)
    const projectId = values.get(`${prefix}${selected}_PROJECT_ID`)
    if (!key || !projectId)
      throw new Error("Selected PostHog API key and project ID are required in SSM")
    const host = (
      values.get(`${prefix}${selected}_HOST`) ||
      values.get(`${prefix}POSTHOG_HOST`) ||
      "https://us.i.posthog.com"
    ).replace(/\/$/, "")
    const url = new URL(host)
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      throw new Error("PostHog host must be an HTTPS ingestion URL")
    }
    return { key, projectId, host, environment }
  } finally {
    client.destroy()
  }
}
