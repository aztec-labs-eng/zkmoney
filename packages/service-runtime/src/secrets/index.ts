import { SSMClient, GetParametersByPathCommand } from "@aws-sdk/client-ssm"

export type SecretsEnvironment = "dev" | "staging" | "prod" | "playground"

export interface LoadSecretsOptions {
  environment: SecretsEnvironment
  service: string
  region?: string
  override?: boolean
  namespace?: string
}

export function pathPrefix(opts: LoadSecretsOptions): string {
  const root = `/obsidion/${opts.environment === "playground" ? "plyg" : opts.environment}`
  const namespace = opts.namespace ?? root
  if (
    namespace !== root &&
    !(
      opts.environment === "playground" &&
      /^\/obsidion\/plyg\/deployments\/[a-z]([a-z0-9-]{0,6}[a-z0-9])?$/.test(namespace)
    )
  ) {
    throw new Error("Secret namespace does not belong to this environment")
  }
  if (!/^[a-z][a-z0-9-]*$/.test(opts.service)) throw new Error("Invalid service namespace")
  return `${namespace}/${opts.service}/`
}

async function fetchPath(client: SSMClient, path: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  let nextToken: string | undefined
  do {
    const res = await client.send(
      new GetParametersByPathCommand({
        Path: path,
        WithDecryption: true,
        Recursive: false,
        NextToken: nextToken,
      }),
    )
    for (const p of res.Parameters ?? []) {
      const name = p.Name ?? ""
      const key = name.slice(path.length)
      if (!key || p.Value === undefined) continue
      out[key] = p.Value
    }
    nextToken = res.NextToken
  } while (nextToken)
  return out
}

export async function loadSecretsIntoEnv(opts: LoadSecretsOptions): Promise<void> {
  const source = process.env.OBSIDION_SECRETS_SOURCE ?? "env"
  if (source === "env") return

  if (source !== "aws") {
    throw new Error(
      `Unknown OBSIDION_SECRETS_SOURCE=${source}. Expected "aws" or "env" (or unset).`,
    )
  }

  const client = new SSMClient({
    region: opts.region ?? process.env.AWS_REGION ?? "us-east-1",
  })

  const path = pathPrefix({
    ...opts,
    namespace: opts.namespace ?? process.env.OBSIDION_SECRETS_PREFIX,
  })
  const service = await fetchPath(client, path)

  if (Object.keys(service).length === 0) {
    throw new Error(`No parameters found under ${path}`)
  }

  for (const [k, v] of Object.entries(service)) {
    if (opts.override || !process.env[k]) {
      process.env[k] = v
    }
  }
}
