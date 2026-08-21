// Operator migration task, run inside the VPC where the private RDS is reachable: invoked
// directly with `aws lambda invoke`, never via API Gateway. Applies the checked-in Postgres
// migrations with the campaign secret's database URL. Role bootstrap and ad-hoc psql go through
// the SSM bastion instead (iac/launch-campaign/rds.tf).

import { closeDb, createDb } from "../db"
import { migrate } from "../migrate"
import { loadSecretsIntoEnv } from "./secrets"

const MIGRATE_KIND = "lcw.db-migrate"

export type DbAdminInvokeEvent = { lcwTask: typeof MIGRATE_KIND }

export function isDbAdminInvoke(event: unknown): event is DbAdminInvokeEvent {
  return (event as { lcwTask?: unknown } | null)?.lcwTask === MIGRATE_KIND
}

export async function runDbAdminTask(_event: DbAdminInvokeEvent): Promise<unknown> {
  const arn = process.env.CAMPAIGN_SECRETS_ARN?.trim()
  if (!arn) throw new Error("CAMPAIGN_SECRETS_ARN is not set on the function")
  await loadSecretsIntoEnv(arn)
  // Direct (unpooled) URL first, like migrate-cli: the runner's session advisory lock needs one
  // backend for the whole run, which the RDS Proxy's multiplexing can't promise.
  const databaseUrl = process.env.DATABASE_URL_UNPOOLED?.trim() || process.env.DATABASE_URL?.trim()
  if (!databaseUrl) throw new Error("DATABASE_URL missing from the campaign secret")
  const db = await createDb({ databaseUrl, sqlitePath: "" })
  try {
    return { applied: await migrate(db) }
  } finally {
    await closeDb(db)
  }
}
