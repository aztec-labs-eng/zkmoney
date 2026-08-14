// Push the deployed API's Secrets Manager secret from a local dotenv file, then recycle the
// Lambda so warm environments stop serving the old values. Non-interactive; credentials come
// from the ambient chain:
//   AWS_PROFILE=zkmoney-dev pnpm secrets:push dev
// The file defaults to .env.secrets.<env> (gitignored). Keep it separate from the local-dev
// .env: the deployed secret differs (https BETTER_AUTH_URL, Postgres DATABASE_URL, no local-only
// keys). Passing a file explicitly works too: pnpm secrets:push dev .env

import { readFileSync } from "node:fs"
import { parseEnv } from "node:util"
import { LambdaClient, UpdateFunctionConfigurationCommand } from "@aws-sdk/client-lambda"
import { PutSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager"

// Never part of the deployed secret: the Lambda role covers S3, SQLite and VITE_* are
// local-only, and PUSH_SQS_* belongs to the broadcast CLI / worker env.
const DROP = [/^OG_IMAGE_S3_ACCESS_KEY_/, /^SQLITE_PATH$/, /^VITE_/, /^PUSH_SQS_/]

const [env = "dev", file = `.env.secrets.${env}`] = process.argv.slice(2)
if (!["dev", "staging", "prod"].includes(env)) {
  console.error(`Usage: pnpm secrets:push <dev|staging|prod> [dotenv-file]`)
  process.exit(1)
}

const values = parseEnv(readFileSync(file, "utf8")) as Record<string, string>
const dropped = Object.keys(values).filter((key) => DROP.some((re) => re.test(key)))
for (const key of dropped) delete values[key]

const name = `launch-campaign-api-${env}`
const region = process.env.AWS_REGION ?? "eu-west-2"
const keys = Object.keys(values)
if (keys.length === 0) {
  console.error(`${file} parsed to zero keys; refusing to overwrite ${name}`)
  process.exit(1)
}

const secrets = new SecretsManagerClient({ region })
const put = await secrets.send(
  new PutSecretValueCommand({ SecretId: name, SecretString: JSON.stringify(values) }),
)
console.log(`${name}: ${keys.length} keys (${keys.join(", ")})`)
if (dropped.length > 0) console.log(`dropped local-only keys: ${dropped.join(", ")}`)
console.log(`secret version ${put.VersionId}`)

const lambda = new LambdaClient({ region })
await lambda.send(
  new UpdateFunctionConfigurationCommand({
    FunctionName: name,
    Description: `secrets update ${new Date().toISOString()}`,
  }),
)
console.log(`${name}: environments recycling; next invoke cold-starts on the new secret`)
