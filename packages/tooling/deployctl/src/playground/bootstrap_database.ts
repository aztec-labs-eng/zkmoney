import { readFileSync } from "node:fs"
import type { ResolvedTarget } from "../target/resolve_target.ts"
import { aws, parameter, root, runPlaygroundCommand } from "./playground_common.ts"

function database(target: ResolvedTarget): void {
  const foundation = JSON.parse(parameter(target, "/obsidion/plyg/facts/foundation") ?? "null")
  if (!foundation) throw new Error("Playground foundation is missing")
  const script = Buffer.from(readFileSync(`${root}/iac/scripts/rds-bootstrap.sh`)).toString("base64")
  const input = {
    TIER: "playground",
    TARGET_DEPLOYMENT: target.deployment,
    AWS_REGION: target.awsRegion,
    RDS_ENDPOINT: foundation.core.rds_endpoint,
    RDS_PORT: foundation.core.rds_port,
    RDS_MASTER_SECRET_ARN: foundation.core.rds_master_secret_arn,
    PLAYGROUND_RESOLVER_DATABASE: Boolean(
      parameter(target, `${target.ssmPrefix}/facts/services/resolver-service/url`),
    ),
  }
  const quote = (value: unknown) => `'${String(value).replaceAll("'", "'\\''")}'`
  const commands = [
    "set -eu",
    "script=$(mktemp)",
    "trap 'rm -f \"$script\"' EXIT",
    `printf %s ${quote(script)} | base64 -d > "$script"`,
    `${Object.entries(input)
      .map(([key, value]) => `${key}=${quote(value)}`)
      .join(" ")} bash "$script"`,
  ]
  const result = aws(target, "ssm", "send-command", {
    InstanceIds: [foundation.bastion_instance_id],
    DocumentName: "AWS-RunShellScript",
    Parameters: { commands },
    TimeoutSeconds: 600,
  })
  const commandId = result.Command.CommandId
  const deadline = Date.now() + 600_000
  while (Date.now() < deadline) {
    const invocation = aws(
      target,
      "ssm",
      "get-command-invocation",
      {
        CommandId: commandId,
        InstanceId: foundation.bastion_instance_id,
      },
      "InvocationDoesNotExist",
    )
    if (invocation?.Status === "Success") {
      console.log(`Database ready: ${target.target}`)
      return
    }
    if (invocation && !["Pending", "InProgress", "Delayed"].includes(invocation.Status)) {
      throw new Error(`Database bootstrap ${invocation.Status}; inspect SSM command ${commandId}`)
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000)
  }
  throw new Error(`Database bootstrap timed out; inspect SSM command ${commandId}`)
}

runPlaygroundCommand(process.argv[2], database)
