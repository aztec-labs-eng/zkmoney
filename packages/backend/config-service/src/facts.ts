import { readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import {
  GetParametersCommand,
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
  /** Which profile document + band this target's reconcile composes into. */
  config?: { profile: string; band: string }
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
