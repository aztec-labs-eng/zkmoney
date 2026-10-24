import { spawnSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { resolveTarget, type ResolvedTarget } from "./target.ts"

const root = resolve(import.meta.dirname, "../../../..")
type Parameters = Record<string, string>
interface Entry {
  path: string
  source: string
  playgroundSource?: string
  required: boolean
  tiers: string[]
  default?: string | Record<string, string>
}

function aws(target: ResolvedTarget, service: string, operation: string, input: object, missing?: string): any {
  const directory = mkdtempSync(`${tmpdir()}/plyg-`)
  const file = `${directory}/request.json`
  try {
    writeFileSync(file, JSON.stringify(input), { mode: 0o600 })
    const result = spawnSync(
      "aws",
      [
        service,
        operation,
        "--region",
        target.awsRegion,
        "--cli-input-json",
        `file://${file}`,
        "--output",
        "json",
        "--no-paginate",
      ],
      { encoding: "utf8" },
    )
    if (result.status !== 0) {
      const code = /An error occurred \(([\w.-]+)\)/.exec(result.stderr ?? "")?.[1]
      if (missing && code === missing) return undefined
      throw new Error(`${service} ${operation} failed (${code ?? "AWS CLI error"})`)
    }
    return result.stdout.trim() ? JSON.parse(result.stdout) : {}
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function parameter(target: ResolvedTarget, name: string): string | undefined {
  return aws(target, "ssm", "get-parameter", { Name: name, WithDecryption: true }, "ParameterNotFound")?.Parameter.Value
}

function parameters(target: ResolvedTarget, path: string): Parameters {
  const values: Parameters = {}
  let nextToken: string | undefined
  do {
    const result = aws(target, "ssm", "get-parameters-by-path", {
      Path: path,
      Recursive: true,
      WithDecryption: true,
      ...(nextToken ? { NextToken: nextToken } : {}),
    })
    for (const item of result.Parameters ?? []) values[item.Name.slice(path.length)] = item.Value
    nextToken = result.NextToken
  } while (nextToken)
  return values
}

function put(target: ResolvedTarget, path: string, value: string, overwrite = true): void {
  aws(target, "ssm", "put-parameter", {
    Name: `${target.ssmPrefix}/${path}`,
    Type: "SecureString",
    Value: value,
    Overwrite: overwrite,
  })
}

function generate(source: string): string {
  switch (source) {
    case "generate:fr":
      return `0x00${randomBytes(31).toString("hex")}`
    case "generate:hex32":
      return randomBytes(32).toString("hex")
    case "generate:password31":
      return randomBytes(24).toString("base64url").slice(0, 31)
    default:
      throw new Error(`No playground generator for ${source}`)
  }
}

function seed(target: ResolvedTarget): void {
  const account = aws(target, "sts", "get-caller-identity", {}).Account
  if (account !== target.awsAccountId) throw new Error("AWS credentials belong to another account")
  const entries: Entry[] = JSON.parse(readFileSync(`${root}/iac/secrets/manifest.json`, "utf8")).entries
  const selected = entries.filter(
    (entry) =>
      (entry.tiers.includes("dev") || entry.tiers.includes("playground")) &&
      !/^(oidc-jwk-cron|zkmoney-api)\/|^web-wallet\/ZKMONEY_METRICS_KEY$/.test(entry.path),
  )
  const defaults = parameters(target, "/obsidion/plyg/defaults/")
  const current = parameters(target, `${target.ssmPrefix}/`)
  const overrides = Object.fromEntries(
    Object.entries(current)
      .filter(([path]) => path.startsWith("overrides/"))
      .map(([path, value]) => [path.slice("overrides/".length), value]),
  )
  const known = new Set(selected.map((entry) => entry.path))
  for (const path of Object.keys(overrides)) {
    if (!known.has(path)) throw new Error(`Unknown playground override: ${path}`)
  }
  const values: Parameters = {}
  const generated: Parameters = {}
  const origins: Parameters = {}
  for (const entry of selected) {
    const { path } = entry
    const source = entry.playgroundSource ?? entry.source
    let fallback = typeof entry.default === "object" ? entry.default.dev : entry.default
    if (path === "common/AZTEC_NODE_URL" && target.generation !== "v5") fallback = undefined
    const shared = defaults[`${target.generation}/${path}`] ?? defaults[path]
    let value: string | undefined = overrides[path]
    let origin = "override"
    if (source.startsWith("mirror:")) {
      const mirrored = values[source.slice("mirror:".length)]
      if (value !== undefined && value !== mirrored) throw new Error(`Override differs from mirror source: ${path}`)
      value = mirrored
      origin = source
    } else if (value === undefined && source.startsWith("generate:")) {
      value = current[`generated/${path}`] ?? current[path] ?? generate(source)
      generated[path] = value
      origin = current[`generated/${path}`] === undefined && current[path] === undefined ? "generated" : "saved"
    } else if (value === undefined) {
      value = shared
      origin = "shared default"
      if (value === undefined && path === "common/AZTEC_NODE_URL") value = target.nodeUrl
      if (value === undefined && path === "web-wallet/V5_ARCHIVE_NODE_URL") value = target.v5ArchiveNodeUrl
      if (value === undefined && source.startsWith("secretsmanager:")) {
        const secret = source.slice("secretsmanager:".length).replace("{generation}", target.generation)
        value = aws(target, "secretsmanager", "get-secret-value", { SecretId: secret }).SecretString
        origin = `Secrets Manager: ${secret}`
      }
      value ??= fallback
    }
    const nodeOverride = process.env.PLYG_NODE_OVERRIDE ?? process.env.NODE_URL
    if (path === "common/AZTEC_NODE_URL" && nodeOverride) {
      value = nodeOverride
      origin = "node override"
    }
    if (path === "web-wallet/V5_ARCHIVE_NODE_URL" && process.env.V5_ARCHIVE_NODE_URL) {
      value = process.env.V5_ARCHIVE_NODE_URL
      origin = "archive override"
    }
    if (value === "" || value === "REPLACE") throw new Error(`Empty or unseeded playground setting: ${path}`)
    if (value === undefined) {
      if (entry.required) throw new Error(`Missing playground default: ${path}`)
      continue
    }
    if (path === "web-wallet/PROXY_ROUTES") {
      let routes
      try {
        routes = JSON.parse(value)
      } catch {
        throw new Error("Invalid web-wallet/PROXY_ROUTES JSON")
      }
      delete routes.usage
      value = JSON.stringify(routes)
    }
    values[path] = value
    origins[path] = origin
  }
  for (const [path, value] of Object.entries(generated)) {
    if (current[`generated/${path}`] === undefined) put(target, `generated/${path}`, value, false)
  }
  for (const [path, value] of Object.entries(values)) {
    if (current[path] !== value) put(target, path, value)
    console.log(`${path}: ${origins[path]}`)
  }
  for (const entry of selected) {
    if (values[entry.path] === undefined && current[entry.path] !== undefined) {
      aws(target, "ssm", "delete-parameter", { Name: `${target.ssmPrefix}/${entry.path}` })
      console.log(`${entry.path}: removed absent optional setting`)
    }
  }
}

function environment(target: ResolvedTarget, destination: string): void {
  const values = parameters(target, `${target.ssmPrefix}/`)
  const node = values["common/AZTEC_NODE_URL"]
  const l1 = values["common/L1_RPC_URL"]
  if (!node || !l1) throw new Error("Playground settings are missing; prepare the deployment first")
  const variables = {
    NODE_URL: node,
    VITE_NODE_URL: node,
    VITE_NODE_API_KEY: values["deploy/AZTEC_NODE_API_KEY"] ?? "",
    VITE_L1_RPC_URL: l1,
    WEB_WALLET_NODE_URL: node,
    WEB_WALLET_L1_RPC_URL: l1,
    VITE_GOOGLE_CLIENT_ID: values["deploy/GOOGLE_CLIENT_ID"] ?? "",
    V5_ARCHIVE_NODE_URL: values["web-wallet/V5_ARCHIVE_NODE_URL"] ?? target.v5ArchiveNodeUrl ?? "",
    VITE_V5_ARCHIVE_NODE_API_KEY: values["web-wallet/V5_ARCHIVE_NODE_API_KEY"] ?? "",
  }
  for (const value of Object.values(variables)) {
    if (/[\r\n]/.test(value)) throw new Error("Playground build settings must be single-line values")
  }
  appendFileSync(
    destination,
    Object.entries(variables)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(""),
    { mode: 0o600 },
  )
  chmodSync(destination, 0o600)
}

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

const [action, selection, destination] = process.argv.slice(2)
try {
  const target = resolveTarget(root, selection)
  if (!target.deployment) throw new Error("This command requires a playground deployment")
  if (action === "secrets") seed(target)
  else if (action === "env" && destination) environment(target, destination)
  else if (action === "database") database(target)
  else if (action === "check-database") {
    if (!parameter(target, `${target.ssmPrefix}/account-service/DATABASE_URL`)) {
      throw new Error("Playground database is missing; include infra or run deployctl target prepare")
    }
  } else throw new Error("Usage: playground.ts secrets|database|env playground/<name> [env-file]")
} catch (error) {
  console.error(error instanceof Error ? error.message : "Playground preparation failed")
  process.exitCode = 1
}
