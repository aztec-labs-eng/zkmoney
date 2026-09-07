// Push the deployed secrets from a local dotenv file, then recycle the Lambdas so warm
// environments stop serving the old values. Two secrets are covered: the API's
// (launch-campaign-api-<env>, the whole file minus local-only keys) and the push worker's
// (launch-campaign-push-<env>, just the delivery subset). Non-interactive; AWS_PROFILE defaults
// to zkmoney-<env> from the environment argument (scripts/aws-profile.ts), so ambient defaults
// can never write another account's secrets:
//   pnpm secrets:push dev
// The file defaults to .env.secrets.<env> (gitignored). Keep it separate from the local-dev
// .env: the deployed secret differs (https BETTER_AUTH_URL, Postgres DATABASE_URL, no local-only
// keys). Passing a file explicitly works too: pnpm secrets:push dev .env

import { readFileSync } from "node:fs"
import { parseEnv } from "node:util"
import { LambdaClient, UpdateFunctionConfigurationCommand } from "@aws-sdk/client-lambda"
import { PutSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager"
import { createPosthogFactsSender } from "../src/api/posthog"
import { selectAwsProfile } from "./aws-profile"

// Never part of any deployed secret: the Lambda roles cover S3/SQS, SQLite and VITE_* are
// local-only, PUSH_SQS_* is broadcast-CLI config, Terraform sets the OG bucket/region/CDN
// base directly on the function (which wins over secret keys anyway), and BASIC_AUTH_* is
// Vercel-middleware-only (the API runs ungated).
const DROP = [
  /^OG_IMAGE_S3_ACCESS_KEY_/,
  /^OG_IMAGE_(BUCKET|S3_REGION|PUBLIC_BASE_URL)$/,
  /^SQLITE_PATH$/,
  /^VITE_/,
  /^CAMPAIGN_ENV$/,
  /^PUSH_SQS_/,
  /^BASIC_AUTH_/,
]

// What the push worker reads (push-lambda.ts); everything else stays API-only.
const WORKER_KEYS = ["DATABASE_URL", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT", "DEBUG"]

const [env = "dev", file = `.env.secrets.${env}`] = process.argv.slice(2)
if (!["dev", "staging", "prod"].includes(env)) {
  console.error(`Usage: pnpm secrets:push <dev|staging|prod> [dotenv-file]`)
  process.exit(1)
}
selectAwsProfile(env)

const values = parseEnv(readFileSync(file, "utf8")) as Record<string, string>
const dropped = Object.keys(values).filter((key) => DROP.some((re) => re.test(key)))
for (const key of dropped) delete values[key]

// Validate the project selection without sending any events.
createPosthogFactsSender({ ...values, CAMPAIGN_ENV: env })

const region = process.env.AWS_REGION ?? "eu-west-2"
if (Object.keys(values).length === 0) {
  console.error(`${file} parsed to zero keys; refusing to overwrite the secrets`)
  process.exit(1)
}
if (dropped.length > 0) console.log(`dropped local-only keys: ${dropped.join(", ")}`)

const secrets = new SecretsManagerClient({ region })
const lambda = new LambdaClient({ region })

async function push(secretId: string, functionName: string, payload: Record<string, string>) {
  const keys = Object.keys(payload)
  const put = await secrets.send(
    new PutSecretValueCommand({ SecretId: secretId, SecretString: JSON.stringify(payload) }),
  )
  console.log(`${secretId}: ${keys.length} keys (${keys.join(", ")}) -> version ${put.VersionId}`)
  await lambda.send(
    new UpdateFunctionConfigurationCommand({
      FunctionName: functionName,
      Description: `secrets update ${new Date().toISOString()}`,
    }),
  )
  console.log(`${functionName}: environments recycling; next invoke cold-starts on the new secret`)
}

await push(`launch-campaign-api-${env}`, `launch-campaign-api-${env}`, values)

const workerValues = Object.fromEntries(
  WORKER_KEYS.filter((key) => values[key] !== undefined).map((key) => [key, values[key]]),
)
if (Object.keys(workerValues).length > 0) {
  await push(`launch-campaign-push-${env}`, `launch-campaign-push-worker-${env}`, workerValues)
} else {
  console.log(`no worker keys (${WORKER_KEYS.join(", ")}) in ${file}; push secret left untouched`)
}
