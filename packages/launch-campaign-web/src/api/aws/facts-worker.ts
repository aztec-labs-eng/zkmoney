import { closeDb, createDb, type Db } from "../db"
import { loadDbEnv } from "../env"
import { forwardFacts, parseFactsArgs } from "../factsForward"
import { createConfiguredFactsSender } from "../posthog"
import { readFactsConfig } from "./facts-config"
import { loadSecretsIntoEnv } from "./secrets"

export async function handler(event: unknown) {
  const started = Date.now()
  let stage = "payload"
  let db: Db | undefined
  let dry = false
  try {
    const payload = event as { lcwTask?: unknown; argv?: unknown } | null
    if (
      payload?.lcwTask !== "lcw.facts-forward" ||
      !Array.isArray(payload.argv) ||
      !payload.argv.every((arg) => typeof arg === "string")
    ) {
      throw new Error("Expected lcw.facts-forward with a string argv array")
    }
    const options = parseFactsArgs(payload.argv)
    dry = options.dry === true
    stage = "ssm-config"
    // Resolve before loading the campaign secret so it cannot select the tier or SSM region.
    const config = await readFactsConfig()
    stage = "database-config"
    const arn = process.env.CAMPAIGN_SECRETS_ARN?.trim()
    if (!arn) throw new Error("CAMPAIGN_SECRETS_ARN is required")
    await loadSecretsIntoEnv(arn)
    const dbEnv = loadDbEnv()
    if (!dbEnv.databaseUrl && !dbEnv.rdsProxy) throw new Error("Database configuration is required")
    db = await createDb(dbEnv)
    stage = "forward"
    const summary = await forwardFacts(db, createConfiguredFactsSender(config), options)
    stage = "database-close"
    await closeDb(db)
    db = undefined
    const result = {
      job: "lcw.facts-forward",
      environment: config.environment,
      status: dry ? "dry-run" : "success",
      durationMs: Date.now() - started,
      projectId: config.projectId,
      ...summary,
    }
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return result
  } catch {
    process.stderr.write(
      JSON.stringify({
        job: "lcw.facts-forward",
        status: "failure",
        stage,
        dry,
        durationMs: Date.now() - started,
      }) + "\n",
    )
    // AWS and database errors can contain credentials or row values.
    throw new Error(
      `Facts forwarding failed at ${stage}; inspect the worker configuration and operational logs`,
    )
  } finally {
    if (db) await closeDb(db).catch(() => {})
  }
}
