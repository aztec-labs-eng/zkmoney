import { readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import {
  GetParameterCommand,
  GetParametersCommand,
  GetParametersByPathCommand,
  type GetParametersCommandOutput,
  SSMClient,
} from "@aws-sdk/client-ssm"

/**
 * Published deployment facts. `iac/deployment/environment.tf` writes non-secret infra outputs as
 * SSM parameters under `<ssmPrefix>/facts/`; this is the read side. Environment identity comes from
 * the checked-in `iac/deployment/envs/<env>.json` shared with `scripts/deployctl`.
 */

const ENVS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../iac/deployment/envs")

export interface DeployEnv {
  env: string
  awsAccountId: string
  awsRegion: string
  ssmPrefix: string
  network?: string
  profile?: string
}

export function loadEnv(name: string): DeployEnv {
  const path = resolve(ENVS_DIR, `${name}.json`)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    throw new Error(`unknown environment ${name} (no readable ${path})`)
  }
  const env = parsed as DeployEnv
  if (env.env !== name || !env.awsRegion || !env.ssmPrefix) {
    throw new Error(`malformed environment file ${path}`)
  }
  return env
}

export async function resolveReleaseTable(
  env: DeployEnv,
  client?: Pick<SSMClient, "send">,
): Promise<string> {
  const name = `${env.ssmPrefix}/facts/deployments/table-name`
  const ssm = client ?? new SSMClient({ region: env.awsRegion })
  const result = await ssm.send(
    new GetParameterCommand({ Name: name }) as Parameters<SSMClient["send"]>[0],
  )
  const value = (result as { Parameter?: { Value?: string } }).Parameter?.Value
  if (!value) throw new Error(`no deployments table fact at ${name}`)
  return value
}

const CLIENT_SAFE_FACT_PREFIXES = ["address-registry/", "config-service/", "services/"]

/** Snapshot only facts that can safely be projected into a public client config profile. */
export async function resolveClientSafeInfraFacts(
  env: DeployEnv,
  client?: Pick<SSMClient, "send">,
): Promise<Record<string, string>> {
  const prefix = `${env.ssmPrefix}/facts/`
  const ssm = client ?? new SSMClient({ region: env.awsRegion })
  const facts: Record<string, string> = {}
  let nextToken: string | undefined
  do {
    const result = await ssm.send(
      new GetParametersByPathCommand({ Path: prefix, Recursive: true, NextToken: nextToken }) as Parameters<
        SSMClient["send"]
      >[0],
    )
    const page = result as {
      Parameters?: Array<{ Name?: string; Value?: string }>
      NextToken?: string
    }
    for (const parameter of page.Parameters ?? []) {
      if (!parameter.Name || parameter.Value === undefined || !parameter.Name.startsWith(prefix)) continue
      const key = parameter.Name.slice(prefix.length)
      if (CLIENT_SAFE_FACT_PREFIXES.some((allowed) => key.startsWith(allowed))) {
        facts[key] = parameter.Value
      }
    }
    nextToken = page.NextToken
  } while (nextToken)
  return Object.fromEntries(Object.entries(facts).sort(([a], [b]) => a.localeCompare(b)))
}

export interface ConfigServiceFacts {
  bucket: string
  distributionId: string
}

export async function resolveConfigServiceFacts(
  env: DeployEnv,
  client?: Pick<SSMClient, "send">,
): Promise<ConfigServiceFacts> {
  const prefix = `${env.ssmPrefix}/facts/config-service`
  const names = [`${prefix}/bucket`, `${prefix}/distribution-id`]
  const ssm = client ?? new SSMClient({ region: env.awsRegion })
  const result = (await ssm.send(
    new GetParametersCommand({ Names: names }) as Parameters<SSMClient["send"]>[0],
  )) as GetParametersCommandOutput
  const values = new Map(result.Parameters?.map((p) => [p.Name, p.Value]) ?? [])
  const bucket = values.get(names[0])
  const distributionId = values.get(names[1])
  if (!bucket || !distributionId) {
    throw new Error(
      `no config-service facts under ${prefix} — is enable_config_service on for ${env.env}?`,
    )
  }
  return { bucket, distributionId }
}
