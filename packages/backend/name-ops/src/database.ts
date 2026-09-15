import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm"
import pg, { type PoolClient } from "pg"

const ssm = new SSMClient({})
let pool: pg.Pool | undefined

async function databaseUrl(env: NodeJS.ProcessEnv): Promise<string> {
  const parameterName = env.NAME_OPS_DATABASE_URL_PARAMETER?.trim()
  if (!parameterName) throw new Error("name-ops configuration is missing its database parameter")
  const response = await ssm.send(new GetParameterCommand({ Name: parameterName, WithDecryption: true }))
  const value = response.Parameter?.Value
  if (!value) throw new Error("name-ops database parameter has no value")
  return value
}

async function getPool(env: NodeJS.ProcessEnv): Promise<pg.Pool> {
  if (pool) return pool
  const connectionString = await databaseUrl(env)
  pool = new pg.Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 30_000,
    ssl: { rejectUnauthorized: false },
  })
  pool.on("error", (error) => {
    console.error(JSON.stringify({ event: "name_ops_idle_database_error", errorName: error.name }))
  })
  return pool
}

export async function withNameOpsTransaction<T>(
  env: NodeJS.ProcessEnv,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await (await getPool(env)).connect()
  try {
    await client.query("BEGIN")
    await client.query("SET LOCAL statement_timeout = '30s'")
    await client.query("SELECT pg_advisory_xact_lock(hashtext('obsidion-name-ops'))")
    const result = await work(client)
    await client.query("COMMIT")
    return result
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
