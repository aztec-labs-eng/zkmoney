// Operator tasks run inside the VPC where the private RDS is reachable: invoked directly with
// `aws lambda invoke`, never via API Gateway, against the app's configured database. Migrate
// applies the checked-in Postgres migrations; access runs the queue
// list/grant command (src/api/access.ts). Role bootstrap and ad-hoc psql go through the SSM
// bastion instead (iac/launch-campaign/rds.tf).

import { runAccess } from "../access"
import { closeDb, createDb } from "../db"
import { loadDbEnv } from "../env"
import { runFactsForward } from "../factsForward"
import { migrate } from "../migrate"
import { createPosthogFactsSender } from "../posthog"
import { readDeployedFactsKey } from "./factsKey"
import { loadSecretsIntoEnv } from "./secrets"

export type DbAdminInvokeEvent =
  | { lcwTask: "lcw.db-migrate" }
  | { lcwTask: "lcw.access"; argv: string[] }
  | { lcwTask: "lcw.facts-forward"; argv: string[] }

export function isDbAdminInvoke(event: unknown): event is DbAdminInvokeEvent {
  const task = (event as { lcwTask?: unknown } | null)?.lcwTask
  return task === "lcw.db-migrate" || task === "lcw.access" || task === "lcw.facts-forward"
}

export async function runDbAdminTask(event: DbAdminInvokeEvent): Promise<unknown> {
  const arn = process.env.CAMPAIGN_SECRETS_ARN?.trim()
  if (!arn) throw new Error("CAMPAIGN_SECRETS_ARN is not set on the function")
  await loadSecretsIntoEnv(arn)
  const dbEnv = loadDbEnv()
  if (!dbEnv.databaseUrl && !dbEnv.rdsProxy) {
    throw new Error("database configuration is missing")
  }
  const db = await createDb(dbEnv)
  try {
    switch (event.lcwTask) {
      case "lcw.access":
        return await runAccess(db, event.argv)
      case "lcw.facts-forward":
        return await runFactsForward(
          db,
          event.argv,
          createPosthogFactsSender(),
          readDeployedFactsKey,
        )
      case "lcw.db-migrate":
        return { applied: await migrate(db) }
      default:
        return event satisfies never
    }
  } finally {
    await closeDb(db)
  }
}
