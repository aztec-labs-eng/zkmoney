/**
 * AWS Secrets Manager loader for backend services.
 *
 * Naming convention: `zk_money/<environment>/<service>/<key>`
 *   environment ∈ {dev, staging, prod}  (deployment tier; orthogonal to L2 network)
 *   service ∈ {deploy, bridge-relayer, fees, email-registry, ens-gateway, sender-discovery}
 *
 * Secret payload format: a JSON object whose keys map 1:1 to env var names. Example for
 * `zk_money/staging/bridge-relayer/runtime`:
 *
 *   {
 *     "RELAYER_PRIVATE_KEY": "0x...",
 *     "L1_RPC_URL": "https://..."
 *   }
 *
 * A service's startup calls `loadSecretsIntoEnv()` once before reading process.env. In CI, the
 * deploy workflow uses `aws secretsmanager get-secret-value --query SecretString --output text`
 * via the OIDC-authenticated role, so this loader is only needed inside long-running containers.
 *
 * Local development: set `ZK_MONEY_SECRETS_SOURCE=env` (or unset) to skip Secrets Manager and
 * use `.env` / shell env directly. Setting it to `aws` forces the loader to fetch.
 */

import {
  SecretsManagerClient,
  GetSecretValueCommand,
} from "@aws-sdk/client-secrets-manager"

export type SecretsEnvironment = "staging" | "testnet" | "mainnet"

export interface LoadSecretsOptions {
  environment: SecretsEnvironment
  service: string
  /** Logical secret name under the service path. Defaults to "runtime". */
  name?: string
  /** AWS region. Defaults to AWS_REGION env or "us-east-1". */
  region?: string
  /** Override existing process.env values. Default false (env wins so local overrides work). */
  override?: boolean
}

export function secretId(opts: LoadSecretsOptions): string {
  return `zk_money/${opts.environment}/${opts.service}/${opts.name ?? "runtime"}`
}

export async function loadSecretsIntoEnv(opts: LoadSecretsOptions): Promise<void> {
  const source = process.env.ZK_MONEY_SECRETS_SOURCE ?? "env"
  if (source === "env") return

  if (source !== "aws") {
    throw new Error(
      `Unknown ZK_MONEY_SECRETS_SOURCE=${source}. Expected "aws" or "env" (or unset).`,
    )
  }

  const client = new SecretsManagerClient({
    region: opts.region ?? process.env.AWS_REGION ?? "us-east-1",
  })
  const id = secretId(opts)
  const out = await client.send(new GetSecretValueCommand({ SecretId: id }))
  if (!out.SecretString) {
    throw new Error(`Secret ${id} has no SecretString payload`)
  }

  let parsed: Record<string, string>
  try {
    parsed = JSON.parse(out.SecretString)
  } catch (e) {
    throw new Error(`Secret ${id} is not valid JSON: ${(e as Error).message}`)
  }

  for (const [k, v] of Object.entries(parsed)) {
    if (opts.override || !process.env[k]) {
      process.env[k] = v
    }
  }
}
