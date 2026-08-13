import { readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import { GetParametersByPathCommand, SSMClient } from "@aws-sdk/client-ssm"

/**
 * Published deployment facts. `iac/deployment/environment.tf` writes non-secret infra outputs as
 * SSM parameters under `<ssmPrefix>/facts/`; this is the read side, and only for the case shell
 * cannot serve: projecting the whole subtree into a document. Reading a single fact is one
 * `aws ssm get-parameter` — `.github/scripts/read-ssm-facts.sh`, which is how callers get the table name.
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
