// Code-only deploy of the backend Lambdas (API + push worker + facts worker + origin authorizer), the
// local equivalent of CI's deploy-backend-<env> job: build the zips, upload them, wait for the
// updates, then run the bundled migrations. The environment argument is validated before
// anything builds, so a missing argument fails instantly.
// Infra changes (new resources, env vars, roles) still go through terraform (iac/launch-campaign).
// Credentials come from the environment argument: AWS_PROFILE defaults to zkmoney-<env>
// (scripts/aws-profile.ts), so the wrong account is never targeted by ambient defaults.
//   pnpm deploy:backend staging

import { execSync } from "node:child_process"
import { readFileSync } from "node:fs"
import {
  GetFunctionCommand,
  InvokeCommand,
  LambdaClient,
  ResourceNotFoundException,
  UpdateFunctionCodeCommand,
  waitUntilFunctionUpdatedV2,
} from "@aws-sdk/client-lambda"
import { defaultRegion, selectAwsProfile } from "./aws-profile"

const [env] = process.argv.slice(2)
if (!env || !["dev", "staging", "prod"].includes(env)) {
  console.error("Usage: pnpm deploy:backend <dev|staging|prod>")
  process.exit(1)
}
selectAwsProfile(env)

execSync(`pnpm build:api-lambda && pnpm build:push-lambda${env === "dev" ? "" : " && pnpm build:facts-lambda"}`, { stdio: "inherit" })

const functions = [
  { name: `launch-campaign-api-${env}`, zip: "dist-lambda/api-lambda.zip" },
  { name: `launch-campaign-push-worker-${env}`, zip: "dist-lambda/push-lambda.zip" },
  ...(env === "dev" ? [] : [{ name: `launch-campaign-facts-${env}`, zip: "dist-lambda/facts-lambda.zip" }]),
]

const lambda = new LambdaClient({ region: process.env.AWS_REGION ?? defaultRegion(env) })

// Only a genuine missing authorizer is skippable during infrastructure rollout. Permission or
// network failures must fail the deploy, otherwise CI can silently leave auth code stale.
const authorizer = { name: `launch-campaign-authorizer-${env}`, zip: "dist-lambda/api-lambda.zip" }
try {
  await lambda.send(new GetFunctionCommand({ FunctionName: authorizer.name }))
  functions.push(authorizer)
} catch (error) {
  if (!(error instanceof ResourceNotFoundException)) throw error
  console.log(`${authorizer.name}: not created by Terraform yet; skipping`)
}

for (const fn of functions) {
  const ZipFile = readFileSync(fn.zip)
  await lambda.send(new UpdateFunctionCodeCommand({ FunctionName: fn.name, ZipFile }))
  console.log(`${fn.name}: uploaded ${fn.zip} (${(ZipFile.length / 1024 / 1024).toFixed(1)} MB)`)
}
for (const fn of functions) {
  await waitUntilFunctionUpdatedV2({ client: lambda, maxWaitTime: 120 }, { FunctionName: fn.name })
}

// Same order as CI: the migrate task applies the just-deployed bundle's migration files.
const res = await lambda.send(
  new InvokeCommand({
    FunctionName: functions[0].name,
    Payload: JSON.stringify({ lcwTask: "lcw.db-migrate" }),
  }),
)
const body = new TextDecoder().decode(res.Payload)
if (res.FunctionError) {
  console.error(`migrations failed (${res.FunctionError}): ${body}`)
  process.exit(1)
}
console.log(`migrations: ${body}`)
