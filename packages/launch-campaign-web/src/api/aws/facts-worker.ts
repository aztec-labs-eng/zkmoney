import { closeDb, createDb, type Db } from "../db"
import { loadDbEnv } from "../env"
import { forwardFacts, parseFactsArgs } from "../factsForward"
import { createConfiguredFactsSender } from "../posthog"
import { readFactsConfig } from "./facts-config"
import { FactsConfigError, factsErrorDetails } from "./facts-errors"
import { readSecretKeys } from "./secrets"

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
      throw new FactsConfigError("invalid-payload")
    }
    let options: ReturnType<typeof parseFactsArgs>
    try {
      options = parseFactsArgs(payload.argv)
    } catch {
      throw new FactsConfigError("invalid-arguments")
    }
    dry = options.dry === true
    stage = "ssm-config"
    // The campaign secret never selects the tier, SSM region, or PostHog destination.
    const config = await readFactsConfig()
    stage = "database-config"
    const arn = process.env.CAMPAIGN_SECRETS_ARN?.trim()
    if (!arn) throw new FactsConfigError("missing-campaign-secret")
    const secret = await readSecretKeys(arn, [
      "DATABASE_URL",
      "DATABASE_CONNECTION_MODE",
      "DATABASE_PROXY_HOST",
      "DATABASE_PROXY_PORT",
      "DATABASE_PROXY_DATABASE",
      "DATABASE_PROXY_USER",
      "DATABASE_PROXY_AWS_REGION",
      "DATABASE_APPLICATION_NAME",
    ])
    // Keep secrets invocation-local so warm workers see rotations and removed values.
    // Explicit Lambda settings retain precedence over the secret document.
    let dbEnv: ReturnType<typeof loadDbEnv>
    try {
      dbEnv = loadDbEnv({ ...secret, ...process.env })
    } catch {
      throw new FactsConfigError("invalid-database-config")
    }
    if (!dbEnv.databaseUrl && !dbEnv.rdsProxy) throw new FactsConfigError("missing-database-config")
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
  } catch (error) {
    const details = factsErrorDetails(error)
    process.stderr.write(
      JSON.stringify({
        job: "lcw.facts-forward",
        status: "failure",
        stage,
        ...details,
        dry,
        durationMs: Date.now() - started,
      }) + "\n",
    )
    // AWS and database errors can contain credentials or row values.
    throw new Error(`Facts forwarding failed at ${stage}: ${details.errorType} (${details.reason})`)
  } finally {
    if (db) await closeDb(db).catch(() => {})
  }
}
