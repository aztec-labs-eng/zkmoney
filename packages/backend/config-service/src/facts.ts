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
 * Published deployment facts. `iac/deployment/ssm-facts.tf` writes non-secret infra outputs as SSM
 * parameters under `<ssmPrefix>/facts/`; this is the read side. Target identity comes from the
 * checked-in `targets/<target>.json` shared with `scripts/deployctl`.
 */

const TARGETS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../targets")

export interface DeployTarget {
  target: string
  awsAccountId: string
  awsRegion: string
  ssmPrefix: string
  contracts?: { network: string }
  config?: { profile: string }
}

export function loadTarget(name: string): DeployTarget {
  const path = resolve(TARGETS_DIR, `${name}.json`)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    throw new Error(`unknown target ${name} (no readable ${path})`)
  }
  const target = parsed as DeployTarget
  if (target.target !== name || !target.awsRegion || !target.ssmPrefix) {
    throw new Error(`malformed target file ${path}`)
  }
  return target
}

export async function resolveReleaseTable(
  target: DeployTarget,
  client?: Pick<SSMClient, "send">,
): Promise<string> {
  const name = `${target.ssmPrefix}/facts/deployment-releases/table-name`
  const ssm = client ?? new SSMClient({ region: target.awsRegion })
  const result = await ssm.send(
    new GetParameterCommand({ Name: name }) as Parameters<SSMClient["send"]>[0],
  )
  const value = (result as { Parameter?: { Value?: string } }).Parameter?.Value
  if (!value) throw new Error(`no deployment release table fact at ${name}`)
  return value
}

const CLIENT_SAFE_FACT_PREFIXES = ["address-registry/", "config-service/", "services/"]

/** Snapshot only facts that can safely be projected into a public client config profile. */
export async function resolveClientSafeInfraFacts(
  target: DeployTarget,
  client?: Pick<SSMClient, "send">,
): Promise<Record<string, string>> {
  const prefix = `${target.ssmPrefix}/facts/`
  const ssm = client ?? new SSMClient({ region: target.awsRegion })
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
  target: DeployTarget,
  client?: Pick<SSMClient, "send">,
): Promise<ConfigServiceFacts> {
  const prefix = `${target.ssmPrefix}/facts/config-service`
  const names = [`${prefix}/bucket`, `${prefix}/distribution-id`]
  const ssm = client ?? new SSMClient({ region: target.awsRegion })
  const result = (await ssm.send(
    new GetParametersCommand({ Names: names }) as Parameters<SSMClient["send"]>[0],
  )) as GetParametersCommandOutput
  const values = new Map(result.Parameters?.map((p) => [p.Name, p.Value]) ?? [])
  const bucket = values.get(names[0])
  const distributionId = values.get(names[1])
  if (!bucket || !distributionId) {
    throw new Error(
      `no config-service facts under ${prefix} — is enable_config_service on for ${target.target}?`,
    )
  }
  return { bucket, distributionId }
}
