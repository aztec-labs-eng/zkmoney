// Ad-hoc Postgres tunnel: SSM port forwarding through the environment's bastion to RDS, serving
// psql at 127.0.0.1:15432 (README's database section). Bastion and endpoint are resolved live by
// their stable names, so resource recreation never stales this. Dev has no bastion (Neon).
// Needs the aws CLI and the Session Manager plugin.
//   pnpm db:tunnel staging

import { execSync, spawnSync } from "node:child_process"
import { defaultRegion, selectAwsProfile } from "./aws-profile"

const [env] = process.argv.slice(2)
if (!env || !["staging", "prod"].includes(env)) {
  console.error("Usage: pnpm db:tunnel <staging|prod>")
  process.exit(1)
}
selectAwsProfile(env)

const region = process.env.AWS_REGION ?? defaultRegion(env)
const resolve = (label: string, cmd: string): string => {
  const out = execSync(cmd, { encoding: "utf8" }).trim()
  if (!out || out === "None") {
    console.error(`could not resolve ${label} for ${env}`)
    process.exit(1)
  }
  return out
}

const host = resolve(
  "RDS endpoint",
  `aws rds describe-db-instances --region ${region} --db-instance-identifier launch-campaign-${env} \
    --query 'DBInstances[0].Endpoint.Address' --output text`,
)
const bastion = resolve(
  "bastion instance",
  `aws ec2 describe-instances --region ${region} \
    --filters Name=tag:Name,Values=launch-campaign-bastion-${env} Name=instance-state-name,Values=running \
    --query 'Reservations[0].Instances[0].InstanceId' --output text`,
)

console.log(`tunnel: ${bastion} -> ${host}:5432, psql at 127.0.0.1:15432 (Ctrl+C closes)`)
const res = spawnSync(
  "aws",
  [
    "ssm",
    "start-session",
    "--region",
    region,
    "--target",
    bastion,
    "--document-name",
    "AWS-StartPortForwardingSessionToRemoteHost",
    "--parameters",
    `host=${host},portNumber=5432,localPortNumber=15432`,
  ],
  { stdio: "inherit" },
)
process.exit(res.status ?? 0)
