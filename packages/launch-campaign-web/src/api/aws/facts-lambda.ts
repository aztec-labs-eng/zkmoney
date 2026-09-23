import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm"
import { readSecretKeys } from "./secrets"
import { closeDb, createDb, type Db } from "../db"
import { loadDbEnv, type DbEnv } from "../env"
import { forwardFacts, parseFactsArgs, type ForwardSummary } from "../factsForward"
import { createConfiguredPosthogFactsSender } from "../posthog"
import { readDeployedFactsKey } from "./factsKey"

type FactsEvent = { lcwTask: "lcw.facts-forward"; argv: string[] }
type FactsEnvironment = "staging" | "production"

function isFactsEvent(value: unknown): value is FactsEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const event = value as Record<string, unknown>
  return event.lcwTask === "lcw.facts-forward" &&
    Array.isArray(event.argv) && event.argv.every((arg) => typeof arg === "string") &&
    Object.keys(event).every((key) => key === "lcwTask" || key === "argv")
}

export async function loadFactsPosthogConfig(env: NodeJS.ProcessEnv = process.env): Promise<{
  key: string
  host: string
  projectId: string
  environment: FactsEnvironment
}> {
  const tier = env.CAMPAIGN_ENV?.trim()
  if (tier !== "staging" && tier !== "prod") throw new Error("invalid campaign environment")
  const region = env.FACTS_SSM_REGION?.trim()
  if (region !== "eu-west-2") throw new Error("invalid facts SSM region")
  const environment = tier === "prod" ? "production" : "staging"
  const prefix = `/obsidion/${tier}/zkmoney-api/`
  const selected = environment === "production" ? "POSTHOG_PRODUCTION" : "POSTHOG_STAGING"
  const names = [`${prefix}${selected}_API_KEY`, `${prefix}${selected}_PROJECT_ID`, `${prefix}${selected}_HOST`, `${prefix}POSTHOG_HOST`]
  const client = new SSMClient({ region })
  try {
    const response = await client.send(new GetParametersCommand({ Names: names, WithDecryption: true }))
    const values = new Map(response.Parameters?.map((parameter) => [parameter.Name, parameter.Value]) ?? [])
    const key = values.get(names[0])?.trim()
    if (!key) throw new Error("facts capture key missing")
    const suppliedHost = values.get(names[2])?.trim() || values.get(names[3])?.trim()
    if (suppliedHost) {
      const url = new URL(suppliedHost)
      if (url.protocol !== "https:" || !url.hostname) throw new Error("invalid facts capture host")
    }
    return {
      key,
      host: suppliedHost ?? "https://us.i.posthog.com",
      projectId: values.get(names[1])?.trim() || "unknown",
      environment,
    }
  } finally {
    client.destroy()
  }
}

export async function loadFactsDbEnv(env: NodeJS.ProcessEnv = process.env): Promise<DbEnv> {
  const explicit = loadDbEnv(env)
  if (explicit.rdsProxy || explicit.databaseUrl) return explicit
  if ((env.DATABASE_CONNECTION_MODE?.trim() || "direct") !== "direct") {
    throw new Error("facts database destination missing")
  }
  const secretId = env.CAMPAIGN_SECRETS_ARN?.trim()
  if (!secretId) throw new Error("facts database destination missing")
  const secret = await readSecretKeys(secretId, ["DATABASE_URL"])
  const resolved = loadDbEnv({ ...secret, ...env })
  if (!resolved.databaseUrl) throw new Error("facts database destination missing")
  return resolved
}

export async function handler(event: unknown): Promise<{
  job: string
  environment: FactsEnvironment
  projectId: string
  durationMs: number
  dry: boolean
  sent: ForwardSummary["sent"]
  keyBinding: ForwardSummary["keyBinding"]
}> {
  const started = Date.now()
  let stage = "event-validation"
  let failedStage: string | undefined
  let db: Db | undefined
  let result: {
    job: string
    environment: FactsEnvironment
    projectId: string
    durationMs: number
    dry: boolean
    sent: ForwardSummary["sent"]
    keyBinding: ForwardSummary["keyBinding"]
  } | undefined
  try {
    if (!isFactsEvent(event)) throw new Error("invalid facts event")
    const options = parseFactsArgs(event.argv)
    stage = "posthog-config"
    const config = await loadFactsPosthogConfig()
    stage = "facts-key"
    const key = await readDeployedFactsKey()
    stage = "database-config"
    const dbEnv = await loadFactsDbEnv()
    stage = "database-connect"
    db = await createDb(dbEnv)
    stage = "forward"
    const summary = await forwardFacts(db, createConfiguredPosthogFactsSender(config), key, options)
    result = {
      job: "lcw.facts-forward",
      environment: config.environment,
      projectId: config.projectId,
      durationMs: 0,
      dry: summary.dry,
      sent: summary.sent,
      keyBinding: summary.keyBinding,
    }
  } catch {
    failedStage = stage
  } finally {
    if (db) {
      try {
        await closeDb(db)
      } catch {
        failedStage = "database-close"
      }
    }
  }
  if (failedStage) {
    console.error(JSON.stringify({ job: "lcw.facts-forward", stage: failedStage, durationMs: Date.now() - started, status: "failed" }))
    throw new Error(`facts worker failed: ${failedStage}`)
  }
  result!.durationMs = Date.now() - started
  console.log(JSON.stringify(result))
  return result!
}
