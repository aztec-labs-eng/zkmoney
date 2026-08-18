// Code-only deploy of both backend Lambdas (API + push worker) to an existing environment, the
// local equivalent of CI's deploy-backend-<env> job: upload the dist-lambda zips, wait for the
// updates, then run the bundled migrations. The deploy:backend npm script builds the zips first.
// Infra changes (new resources, env vars, roles) still go through terraform (iac/launch-campaign).
// Credentials come from the ambient chain; AWS_PROFILE defaults to zkmoney-<env>.
//   pnpm deploy:backend staging

import { readFileSync } from "node:fs"
import {
  InvokeCommand,
  LambdaClient,
  UpdateFunctionCodeCommand,
  waitUntilFunctionUpdatedV2,
} from "@aws-sdk/client-lambda"

const [env] = process.argv.slice(2)
if (!env || !["dev", "staging", "prod"].includes(env)) {
  console.error("Usage: pnpm deploy:backend <dev|staging|prod>")
  process.exit(1)
}
process.env.AWS_PROFILE ??= `zkmoney-${env}`

const functions = [
  { name: `launch-campaign-api-${env}`, zip: "dist-lambda/api-lambda.zip" },
  { name: `launch-campaign-push-worker-${env}`, zip: "dist-lambda/push-lambda.zip" },
]

const lambda = new LambdaClient({ region: process.env.AWS_REGION ?? "eu-west-2" })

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
