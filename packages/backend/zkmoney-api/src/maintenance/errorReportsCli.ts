import "dotenv/config"
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { CLOUD_CONSOLE_LIMITS } from "@obsidion/core/constants"
import { loadSecretsIntoEnv, type SecretsEnvironment } from "../../../src/secrets/index.js"
import { metricsEnvironment } from "../environment.js"
import { createPool } from "../db/pool.js"
import {
  MaintenanceUsageError,
  classifyErrorReports,
  previewReportClassification,
  purgeErrorReports,
  sqlState,
  validateClassificationEvidence,
  validateClassificationScope,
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
  if (command !== "purge" && command !== "classify")
    throw new MaintenanceUsageError("Expected purge or classify")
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
      throw new MaintenanceUsageError("Invalid maintenance arguments")
    values[key] = rest[++i]
  }
  const environment = values["--environment"]
  if (environment !== "staging" && environment !== "production")
    throw new MaintenanceUsageError("Explicit --environment staging|production is required")
  if (command === "purge" && Object.keys(values).some((key) => key !== "--environment"))
    throw new MaintenanceUsageError("Purge accepts only environment and execute")
  return { command, execute, environment, values }
}

export async function runMaintenance(args: string[]) {
  const { command, execute, environment, values } = parseMaintenanceArgs(args)
  const tier = process.env.OBSIDION_TIER
  if (!tier)
    throw new MaintenanceUsageError("OBSIDION_TIER must be explicitly set to dev, staging, or prod")
  let deploymentEnvironment: "staging" | "production"
  try {
    deploymentEnvironment = metricsEnvironment({ OBSIDION_TIER: tier })
  } catch {
    throw new MaintenanceUsageError("OBSIDION_TIER must be dev, staging, or prod")
  }
  if (deploymentEnvironment !== environment)
    throw new MaintenanceUsageError("Deployment tier does not match selected environment")

  let scope: ClassificationScope | undefined
  let evidence: ClassificationEvidence | undefined
  if (command === "classify") {
    scope = {
      environment,
      from: values["--from"],
      to: values["--to"],
      maxId: values["--max-id"],
    }
    validateClassificationScope(scope)
    if (execute) {
      if (!values["--evidence"])
        throw new MaintenanceUsageError("--evidence is required for classification execution")
      try {
        evidence = JSON.parse(readFileSync(values["--evidence"], "utf8")) as ClassificationEvidence
      } catch {
        throw new MaintenanceUsageError("Unable to read classification evidence JSON")
      }
      validateClassificationEvidence(scope, evidence)
    }
  }

  await loadSecretsIntoEnv({
    environment: tier as SecretsEnvironment,
    service: "zkmoney-api",
    override: true,
  })
  if (!process.env.DATABASE_URL) throw new MaintenanceUsageError("DATABASE_URL is required")
  const pool = createPool()
  try {
    const policy = await pool.query(
      "SELECT report_environment FROM cloud_console_policy WHERE singleton",
    )
    if (policy.rows[0]?.report_environment !== environment)
      throw new MaintenanceUsageError("Database provenance does not match selected environment")
    if (command === "purge") {
      const preview = () =>
        pool.query(
          "SELECT count(*)::text AS expired FROM error_reports WHERE created_at < statement_timestamp() - ($1 * interval '1 day')",
          [CLOUD_CONSOLE_LIMITS.retentionDays],
        )
      console.log(
        JSON.stringify({
          action: "error_report_retention_preview",
          environment,
          ...(await preview()).rows[0],
        }),
      )
      if (execute) {
        await purgeErrorReports(pool)
        console.log(
          JSON.stringify({
            action: "error_report_retention_remaining",
            environment,
            ...(await preview()).rows[0],
          }),
        )
      }
    } else if (scope) {
      const before = await previewReportClassification(pool, scope)
      console.log(
        JSON.stringify({ action: "error_report_classification_preview", environment, ...before }),
      )
      if (execute && evidence) {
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

export function maintenanceFailureMessage(error: unknown): string {
  if (error instanceof MaintenanceUsageError) return error.message
  const pgCode = sqlState(error)
  return pgCode
    ? `error_report_maintenance_failed pgCode=${pgCode}`
    : "error_report_maintenance_failed"
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMaintenance(process.argv.slice(2)).catch((error) => {
    console.error(maintenanceFailureMessage(error))
    process.exitCode = 1
  })
}
