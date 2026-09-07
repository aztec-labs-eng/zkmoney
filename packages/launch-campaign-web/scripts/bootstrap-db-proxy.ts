// Copies campaign_app credentials from the existing API DATABASE_URL into the dedicated RDS
// Proxy secret. Values never enter arguments, logs, files, or Terraform state.

import { DescribeDBInstancesCommand, RDSClient } from "@aws-sdk/client-rds"
import {
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager"
import { selectAwsProfile } from "./aws-profile"

const [env] = process.argv.slice(2)
if (!env || !["staging", "prod"].includes(env)) {
  console.error("Usage: pnpm db-proxy:bootstrap <staging|prod>")
  process.exit(1)
}
selectAwsProfile(env)

const region = process.env.AWS_REGION ?? "eu-west-2"
const sourceSecretId = `launch-campaign-api-${env}`
const targetSecretId = `launch-campaign-db-proxy-${env}`
const secrets = new SecretsManagerClient({ region })
const rds = new RDSClient({ region })

async function getSecretString(secretId: string): Promise<string | undefined> {
  try {
    const result = await secrets.send(new GetSecretValueCommand({ SecretId: secretId }))
    return result.SecretString
  } catch (error) {
    if ((error as { name?: string }).name === "ResourceNotFoundException") return undefined
    throw error
  }
}

const sourceString = await getSecretString(sourceSecretId)
if (!sourceString) throw new Error(`${sourceSecretId} has no current string value`)
const source = JSON.parse(sourceString) as Record<string, unknown>
if (typeof source.DATABASE_URL !== "string") {
  throw new Error(`${sourceSecretId} has no DATABASE_URL string`)
}

const instance = await rds.send(
  new DescribeDBInstancesCommand({ DBInstanceIdentifier: `launch-campaign-${env}` }),
)
const expectedHost = instance.DBInstances?.[0]?.Endpoint?.Address
if (!expectedHost) throw new Error(`launch-campaign-${env} has no RDS endpoint`)

const url = new URL(source.DATABASE_URL)
const protocol = url.protocol.replace(":", "")
const username = decodeURIComponent(url.username)
const password = decodeURIComponent(url.password)
const database = decodeURIComponent(url.pathname.replace(/^\//, ""))
if (!["postgres", "postgresql"].includes(protocol)) throw new Error("DATABASE_URL is not Postgres")
if (username !== "campaign_app") throw new Error("DATABASE_URL user must be campaign_app")
if (!password) throw new Error("DATABASE_URL has no password")
if (url.hostname !== expectedHost)
  throw new Error("DATABASE_URL does not target this environment's RDS")
if (url.port && url.port !== "5432") throw new Error("DATABASE_URL must use Postgres port 5432")
if (database !== "launch_campaign") throw new Error("DATABASE_URL database must be launch_campaign")

const credentials = { username, password }
const currentString = await getSecretString(targetSecretId)
if (currentString) {
  const current = JSON.parse(currentString) as Record<string, unknown>
  if (current.username === username && current.password === password) {
    console.log(`${targetSecretId}: credentials already current`)
    process.exit(0)
  }
}

const result = await secrets.send(
  new PutSecretValueCommand({
    SecretId: targetSecretId,
    SecretString: JSON.stringify(credentials),
  }),
)
console.log(`${targetSecretId}: updated version ${result.VersionId}`)
