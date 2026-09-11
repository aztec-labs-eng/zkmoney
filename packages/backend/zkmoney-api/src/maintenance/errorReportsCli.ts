import "dotenv/config"
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { loadSecretsIntoEnv } from "../../../src/secrets/index.js"
import { createPool } from "../db/pool.js"
import {
  classifyErrorReports,
  previewReportClassification,
  purgeErrorReports,
  type ClassificationEvidence,
  type ClassificationScope,
} from "./errorReports.js"

export function parseMaintenanceArgs(args: string[]): {
  command: "purge" | "classify"
  execute: boolean
  environment: ClassificationScope["environment"]
  values: Record<string, string>
} {
  const [command, ...rest] = args.filter((arg) => arg !== "--")
  if (command !== "purge" && command !== "classify") throw new Error("Expected purge or classify")
  const values: Record<string, string> = {}
  let execute = false
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i]
    if (key === "--execute" && !execute) {
      execute = true
      continue
    }
    if (
      !["--environment", "--from", "--to", "--max-id", "--evidence"].includes(key) ||
      key in values ||
      !rest[i + 1] ||
      rest[i + 1].startsWith("--")
    )
      throw new Error("Invalid maintenance arguments")
    values[key] = rest[++i]
  }
  const environment = values["--environment"]
  if (environment !== "staging" && environment !== "production")
    throw new Error("Explicit --environment staging|production is required")
  if (command === "purge" && Object.keys(values).some((key) => key !== "--environment"))
    throw new Error("Purge accepts only environment and execute")
  return { command, execute, environment, values }
}

async function main() {
  const { command, execute, environment, values } = parseMaintenanceArgs(process.argv.slice(2))
  const tier = environment === "production" ? "prod" : "staging"
  if (process.env.OBSIDION_TIER && process.env.OBSIDION_TIER !== tier)
    throw new Error("Deployment tier does not match selected environment")
  await loadSecretsIntoEnv({ environment: tier, service: "zkmoney-api", override: true })
  const pool = createPool()
  try {
    const policy = await pool.query(
      "SELECT report_environment FROM cloud_console_policy WHERE singleton",
    )
    if (policy.rows[0]?.report_environment !== environment)
      throw new Error("Database provenance does not match selected environment")
    if (command === "purge") {
      const preview = await pool.query(
        "SELECT count(*)::text AS expired FROM error_reports WHERE created_at < statement_timestamp() - interval '90 days'",
      )
      console.log(
        JSON.stringify({
          action: "error_report_retention_preview",
          environment,
          ...preview.rows[0],
        }),
      )
      if (execute) await purgeErrorReports(pool)
    } else {
      const scope: ClassificationScope = {
        environment,
        from: values["--from"],
        to: values["--to"],
        maxId: values["--max-id"],
      }
      const before = await previewReportClassification(pool, scope)
      console.log(
        JSON.stringify({ action: "error_report_classification_preview", environment, ...before }),
      )
      if (execute) {
        if (!values["--evidence"])
          throw new Error("--evidence is required for classification execution")
        const evidence = JSON.parse(
          readFileSync(values["--evidence"], "utf8"),
        ) as ClassificationEvidence
        await classifyErrorReports(pool, scope, evidence)
        console.log(
          JSON.stringify({
            action: "error_report_classification_remaining",
            environment,
            ...(await previewReportClassification(pool, scope)),
          }),
        )
      }
    }
  } finally {
    await pool.end()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("error_report_maintenance_failed")
    process.exitCode = 1
  })
}
