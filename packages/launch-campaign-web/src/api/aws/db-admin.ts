// Operator database tasks, run inside the VPC where the private RDS is reachable (nothing else
// is): invoked directly with `aws lambda invoke`, never via API Gateway. bootstrap creates the
// static app role (re-running rotates its password) using the RDS-managed master secret that
// Terraform points the function at; migrate applies the checked-in Postgres migrations with the
// app's own DATABASE_URL from the campaign secret.

import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager"
import pg from "pg"
import { closeDb, createDb } from "../db"
import { migrate } from "../migrate"
import { loadSecretsIntoEnv } from "./secrets"

const BOOTSTRAP_KIND = "lcw.db-bootstrap"
const MIGRATE_KIND = "lcw.db-migrate"

export type DbAdminInvokeEvent =
  | { lcwTask: typeof BOOTSTRAP_KIND; appPassword: string }
  | { lcwTask: typeof MIGRATE_KIND }

export function isDbAdminInvoke(event: unknown): event is DbAdminInvokeEvent {
  const kind = (event as { lcwTask?: unknown } | null)?.lcwTask
  return kind === BOOTSTRAP_KIND || kind === MIGRATE_KIND
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is not set on the function`)
  return value
}

async function bootstrap(appPassword: string): Promise<{ role: string; action: string }> {
  if (!appPassword) throw new Error("appPassword is required")
  const arn = requireEnv("CAMPAIGN_RDS_MASTER_SECRET_ARN")
  const res = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: arn }))
  const master = JSON.parse(res.SecretString ?? "{}") as { username?: string; password?: string }
  if (!master.username || !master.password) {
    throw new Error("master secret carries no username/password")
  }

  const database = requireEnv("CAMPAIGN_RDS_DATABASE")
  const client = new pg.Client({
    host: requireEnv("CAMPAIGN_RDS_HOST"),
    database,
    user: master.username,
    password: master.password,
    ssl: { rejectUnauthorized: false },
  })
  await client.connect()
  try {
    const quoted = appPassword.replace(/'/g, "''")
    let action = "created"
    try {
      await client.query(`CREATE ROLE campaign_app LOGIN PASSWORD '${quoted}'`)
    } catch (error) {
      if ((error as { code?: string }).code !== "42710") throw error // not duplicate_object
      await client.query(`ALTER ROLE campaign_app WITH LOGIN PASSWORD '${quoted}'`)
      action = "password rotated"
    }
    await client.query(`GRANT ALL ON DATABASE ${database} TO campaign_app`)
    await client.query("GRANT ALL ON SCHEMA public TO campaign_app")
    return { role: "campaign_app", action }
  } finally {
    await client.end()
  }
}

async function runMigrations(): Promise<{ applied: string[] }> {
  await loadSecretsIntoEnv(requireEnv("CAMPAIGN_SECRETS_ARN"))
  const databaseUrl = process.env.DATABASE_URL?.trim()
  if (!databaseUrl) throw new Error("DATABASE_URL missing from the campaign secret")
  const db = await createDb({ databaseUrl, sqlitePath: "" })
  try {
    return { applied: await migrate(db) }
  } finally {
    await closeDb(db)
  }
}

export async function runDbAdminTask(event: DbAdminInvokeEvent): Promise<unknown> {
  return event.lcwTask === BOOTSTRAP_KIND ? bootstrap(event.appPassword) : runMigrations()
}
