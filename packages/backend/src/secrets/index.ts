/**
 * AWS SSM Parameter Store loader for backend services.
 *
 * Paths: /obsidion/<env>/common/<KEY> + /obsidion/<env>/<service>/<KEY>, merged service-over-common.
 * Each parameter is a SecureString whose value is the env-var verbatim (NOT JSON).
 * Local dev: set OBSIDION_SECRETS_SOURCE=env (or unset) to skip Parameter Store.
 */

import { SSMClient, GetParametersByPathCommand } from "@aws-sdk/client-ssm"

export type SecretsEnvironment = "dev" | "staging" | "prod"

export interface LoadSecretsOptions {
  environment: SecretsEnvironment
  service: string
  /** AWS region. Defaults to AWS_REGION env or "us-east-1". */
  region?: string
  /** Override existing process.env values. Default false (env wins so local overrides work). */
  override?: boolean
}

export function pathPrefix(opts: LoadSecretsOptions): string {
  return `/obsidion/${opts.environment}/${opts.service}/`
}

export function commonPathPrefix(environment: SecretsEnvironment): string {
  return `/obsidion/${environment}/common/`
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

  // Fetch shared values first, then service-specific. Service-specific values
  // override common (per-key) so a service can pin a different value if it
  // ever needs to.
  const common = await fetchPath(client, commonPathPrefix(opts.environment))
  const service = await fetchPath(client, pathPrefix(opts))
  const merged = { ...common, ...service }

  if (Object.keys(merged).length === 0) {
    throw new Error(
      `No parameters found under /obsidion/${opts.environment}/common/ or /obsidion/${opts.environment}/${opts.service}/`,
    )
  }

  for (const [k, v] of Object.entries(merged)) {
    if (opts.override || !process.env[k]) {
      process.env[k] = v
    }
  }
}
