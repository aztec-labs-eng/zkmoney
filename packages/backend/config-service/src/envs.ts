import { readFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"

/**
 * Environment identity, read from the checked-in `iac/deployment/envs/<env>.json` shared with
 * `scripts/deployctl`. Published facts are not read here: they are plain SSM strings, so callers
 * resolve them with `.github/scripts/read-ssm-facts.sh` and pass the values in.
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
