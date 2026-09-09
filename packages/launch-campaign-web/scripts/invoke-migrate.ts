// Run the deployed migrate invoke task (src/api/aws/db-admin.ts) on an environment's API Lambda:
// applies the checked-in Postgres migrations with the DATABASE_URL from the campaign secret.
// AWS_PROFILE defaults to zkmoney-<env> from the environment argument (scripts/aws-profile.ts).
//   pnpm db:migrate:aws staging

import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda"
import { defaultRegion, selectAwsProfile } from "./aws-profile"

const [env] = process.argv.slice(2)
if (!env || !["dev", "staging", "prod"].includes(env)) {
  console.error("Usage: pnpm db:migrate:aws <dev|staging|prod>")
  process.exit(1)
}
selectAwsProfile(env)

const functionName = `launch-campaign-api-${env}`
const lambda = new LambdaClient({ region: process.env.AWS_REGION ?? defaultRegion(env) })
const res = await lambda.send(
  new InvokeCommand({
    FunctionName: functionName,
    Payload: JSON.stringify({ lcwTask: "lcw.db-migrate" }),
  }),
)
const body = new TextDecoder().decode(res.Payload)
if (res.FunctionError) {
  console.error(`${functionName} migration failed (${res.FunctionError}): ${body}`)
  process.exit(1)
}
console.log(`${functionName}: ${body}`)
