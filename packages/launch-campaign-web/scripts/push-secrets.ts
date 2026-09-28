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
import {
  GetFunctionCommand,
  LambdaClient,
  ResourceNotFoundException,
  UpdateFunctionConfigurationCommand,
  waitUntilFunctionUpdatedV2,
} from "@aws-sdk/client-lambda"
import { PutSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager"
import { createPosthogFactsSender } from "../src/api/posthog"
import { defaultRegion, selectAwsProfile } from "./aws-profile"

// Never part of any deployed secret: Terraform owns infrastructure configuration, Lambda roles
// cover AWS access, and the remaining patterns are local or Vercel-only.
const DROP = [
  /^DATABASE_CONNECTION_MODE$/,
  /^DATABASE_PROXY_/,
  /^DATABASE_APPLICATION_NAME$/,
  /^NODE_EXTRA_CA_CERTS$/,
  /^OG_IMAGE_S3_ACCESS_KEY_/,
  /^OG_IMAGE_(BUCKET|S3_REGION|PUBLIC_BASE_URL)$/,
  /^SQLITE_PATH$/,
  /^VITE_/,
  /^CAMPAIGN_ENV$/,
  /^PUSH_SQS_/,
  /^BASIC_AUTH_/,
  /^FACTS_UUID_KEY$/, // SSM only (src/api/aws/factsKey.ts)
]

// What the push worker reads (push-lambda.ts); everything else stays API-only.
const WORKER_KEYS = [
  "DATABASE_URL",
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "VAPID_SUBJECT",
  "DEBUG",
]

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

const region = process.env.AWS_REGION ?? defaultRegion(env)
if (Object.keys(values).length === 0) {
  console.error(`${file} parsed to zero keys; refusing to overwrite the secrets`)
  process.exit(1)
}
if (dropped.length > 0) console.log(`dropped local-only keys: ${dropped.join(", ")}`)
if (values.CAMPAIGN_ORIGIN_SECRET_PREVIOUS) {
  console.warn(
    "CAMPAIGN_ORIGIN_SECRET_PREVIOUS is set: both stamps stay valid until it is removed and pushed again",
  )
}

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
  await waitUntilFunctionUpdatedV2(
    { client: lambda, maxWaitTime: 120 },
    { FunctionName: functionName },
  )
  console.log(`${functionName}: update complete; new invocations load the new secret`)
}

await push(`launch-campaign-api-${env}`, `launch-campaign-api-${env}`, values)

// Recycle the other reader of the API document before the operator resets API Gateway's cache
// and changes edge stamps. Age-based refresh is a fallback, not the rotation synchronization.
const authorizerName = `launch-campaign-authorizer-${env}`
let authorizerExists = true
try {
  await lambda.send(new GetFunctionCommand({ FunctionName: authorizerName }))
} catch (error) {
  if (!(error instanceof ResourceNotFoundException)) throw error
  authorizerExists = false
  console.log(`${authorizerName}: not created by Terraform yet; skipping`)
}
if (authorizerExists) {
  await lambda.send(
    new UpdateFunctionConfigurationCommand({
      FunctionName: authorizerName,
      Description: `secrets update ${new Date().toISOString()}`,
    }),
  )
  await waitUntilFunctionUpdatedV2(
    { client: lambda, maxWaitTime: 120 },
    { FunctionName: authorizerName },
  )
  console.log(
    `${authorizerName}: update complete; reset the HTTP API authorizer cache after reader updates and before switching edge stamps`,
  )
}

const workerValues = Object.fromEntries(
  WORKER_KEYS.filter((key) => values[key] !== undefined).map((key) => [key, values[key]]),
)
if (Object.keys(workerValues).length > 0) {
  await push(`launch-campaign-push-${env}`, `launch-campaign-push-worker-${env}`, workerValues)
} else {
  console.log(`no worker keys (${WORKER_KEYS.join(", ")}) in ${file}; push secret left untouched`)
}
