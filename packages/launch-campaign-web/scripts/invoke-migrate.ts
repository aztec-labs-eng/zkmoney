// Run the deployed migrate invoke task (src/api/aws/db-admin.ts) on an environment's API Lambda:
// applies the checked-in Postgres migrations with the DATABASE_URL from the campaign secret.
// Credentials come from the ambient chain; AWS_PROFILE defaults to zkmoney-<env>.
//   pnpm db:migrate:aws staging

import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda"

const [env] = process.argv.slice(2)
if (!env || !["dev", "staging", "prod"].includes(env)) {
  console.error("Usage: pnpm db:migrate:aws <dev|staging|prod>")
  process.exit(1)
}
process.env.AWS_PROFILE ??= `zkmoney-${env}`

const functionName = `launch-campaign-api-${env}`
const lambda = new LambdaClient({ region: process.env.AWS_REGION ?? "eu-west-2" })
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
