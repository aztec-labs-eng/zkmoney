import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda"
import type { DbAdminInvokeEvent } from "../src/api/aws/db-admin"
import { defaultRegion, selectAwsProfile } from "./aws-profile"

const [env, ...argv] = process.argv.slice(2)
if (argv[0] === "--") argv.shift()
if (!env || !["dev", "staging", "prod"].includes(env)) {
  console.error("Usage: pnpm facts:forward:aws <dev|staging|prod> -- [--dry] [--reset] [--limit N]")
  process.exit(1)
}
selectAwsProfile(env)

const functionName = env === "staging" ? `launch-campaign-facts-${env}` : `launch-campaign-api-${env}`
const lambda = new LambdaClient({ region: process.env.AWS_REGION ?? defaultRegion(env) })
const res = await lambda.send(
  new InvokeCommand({
    FunctionName: functionName,
    Payload: JSON.stringify({ lcwTask: "lcw.facts-forward", argv } satisfies DbAdminInvokeEvent),
  }),
)
const payload = new TextDecoder().decode(res.Payload)
if (res.FunctionError) {
  const { errorMessage } = JSON.parse(payload) as { errorMessage?: string }
  console.error(`${functionName}: ${errorMessage ?? payload}`)
  process.exit(1)
}
const result: unknown = JSON.parse(payload)
console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2))
