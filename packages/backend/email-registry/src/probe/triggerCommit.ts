import { ECSClient, RunTaskCommand } from "@aws-sdk/client-ecs"
import { logger } from "../utils/logger.js"

// Fire the heavy commit ECS task. The probe holds no signing secret and must
// never pass container overrides: the commit task's IAM denies any
// override-bearing RunTask (an `ecs:RunTask` escalation path that would let the
// probe inject ADMIN_SECRET_KEY / FPC_PASSWORD via containerOverrides.environment
// and read secrets R14 bars it from). So we send the bare task def only — the
// task reads NETWORK_KEY and its secrets from its own definition.
//
// Concurrency is the commit task's problem, not the probe's: the commit task
// acquires a DynamoDB conditional-write lock at boot and a duplicate launch
// exits cleanly. The probe just fires.

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

// Comma-separated env → trimmed non-empty list.
function envList(name: string): string[] {
  const list = requireEnv(name)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  if (list.length === 0) throw new Error(`${name} is empty`)
  return list
}

let ecsClient: ECSClient | null = null

function getEcsClient(): ECSClient {
  if (!ecsClient) ecsClient = new ECSClient({ region: process.env.AWS_REGION ?? "eu-west-2" })
  return ecsClient
}

// Launch one commit task. Mirrors the commit task's FARGATE/awsvpc launch
// (subnets + security groups, no public IP). NO `overrides` — see file header.
export async function triggerCommit(): Promise<void> {
  const cluster = requireEnv("COMMIT_CLUSTER")
  const taskDefinition = requireEnv("COMMIT_TASK_DEFINITION")
  const subnets = envList("COMMIT_SUBNETS")
  const securityGroups = envList("COMMIT_SECURITY_GROUPS")

  await getEcsClient().send(
    new RunTaskCommand({
      cluster,
      taskDefinition,
      count: 1,
      launchType: "FARGATE",
      networkConfiguration: {
        awsvpcConfiguration: {
          subnets,
          securityGroups,
          assignPublicIp: "DISABLED",
        },
      },
    }),
  )
  logger.log(`triggerCommit: launched commit task ${taskDefinition} on ${cluster}`)
}
