import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm"
import type { FactsPosthogConfig } from "../posthog"
import { FactsConfigError } from "./facts-errors"

export async function readFactsConfig(
  env: NodeJS.ProcessEnv = process.env,
): Promise<FactsPosthogConfig & { projectId: string }> {
  const tier = env.CAMPAIGN_ENV
  if (tier !== "staging" && tier !== "prod" && tier !== "dev") {
    throw new FactsConfigError("invalid-environment")
  }
  const region = env.FACTS_SSM_REGION?.trim()
  if (!region) throw new FactsConfigError("missing-ssm-region")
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
    if (!key) throw new FactsConfigError("missing-posthog-key")
    if (!projectId) throw new FactsConfigError("missing-posthog-project")
    const host = (
      values.get(`${prefix}${selected}_HOST`) ||
      values.get(`${prefix}POSTHOG_HOST`) ||
      "https://us.i.posthog.com"
    ).replace(/\/$/, "")
    try {
      const url = new URL(host)
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
        throw new FactsConfigError("invalid-posthog-host")
      }
    } catch {
      throw new FactsConfigError("invalid-posthog-host")
    }
    return { key, projectId, host, environment }
  } finally {
    client.destroy()
  }
}
