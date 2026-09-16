// Hosted deployments pause facts forwarding, update all Lambdas, migrate, check readiness, and activate through Terraform.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { resolve } from "node:path"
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

for (const script of ["build:api-lambda", "build:push-lambda", "build:facts-lambda"]) {
  execFileSync("pnpm", [script], { stdio: "inherit" })
}
const repo = resolve(import.meta.dirname, "../../..")
const rolloutEnv = {
  ...process.env,
  AWS_REGION: process.env.AWS_REGION ?? defaultRegion(env),
  // Match the per-environment Terraform wrapper; never migrate one tier's backend into another.
  TF_DATA_DIR: resolve(repo, "iac/launch-campaign", `.terraform-${env}`),
}
function infrastructure(phase: "provision" | "activate", digest = "") {
  execFileSync("bash", [".github/scripts/tf-apply.sh", "launch-campaign", env], {
    cwd: repo,
    stdio: "inherit",
    env: { ...rolloutEnv, FACTS_PHASE: phase, FACTS_CODE_SHA256: digest, PLAN_ONLY: "false" },
  })
}
if (env !== "dev") infrastructure("provision")

const functions = [
  { name: `launch-campaign-api-${env}`, zip: "dist-lambda/api-lambda.zip" },
  { name: `launch-campaign-push-worker-${env}`, zip: "dist-lambda/push-lambda.zip" },
  { name: `launch-campaign-authorizer-${env}`, zip: "dist-lambda/api-lambda.zip" },
]

const lambda = new LambdaClient({ region: process.env.AWS_REGION ?? defaultRegion(env) })

// Only a genuine missing authorizer is skippable during infrastructure rollout. Permission or
// network failures must fail the deploy, otherwise CI can silently leave auth code stale.
try {
  await lambda.send(new GetFunctionCommand({ FunctionName: functions[2].name }))
} catch (error) {
  if (!(error instanceof ResourceNotFoundException)) throw error
  console.log(`${functions[2].name}: not created by Terraform yet; skipping`)
  functions.pop()
}

if (env !== "dev")
  functions.push({ name: `launch-campaign-facts-${env}`, zip: "dist-lambda/facts-lambda.zip" })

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

if (env !== "dev") {
  const digest = createHash("sha256")
    .update(readFileSync("dist-lambda/facts-lambda.zip"))
    .digest("base64")
  execFileSync(
    "python3",
    [".github/scripts/campaign_facts_rollout.py", "ready", env, "--expected-sha", digest],
    {
      cwd: repo,
      stdio: "inherit",
      env: rolloutEnv,
    },
  )
  infrastructure("activate", digest)
}
