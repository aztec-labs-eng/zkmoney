/**
 * The Obsidion contract deploy against the local sandbox. The deployer reads its oxide manifest,
 * portal, domain-owner key and the ClaimFPC's two target inputs from env on every network; this
 * fills them from the files the sandbox oxide deploy writes — the portal is the newest deployment's
 * fee-token bridge — and from the sandbox's own constants, and has the run emit the envelope the
 * sandbox profile is built from.
 *
 * Usage: pnpm deploy:contracts [--version <slot>]   (other deployer flags pass through)
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import dotenv from "dotenv"
import { sandboxPortal } from "./sandboxManifest.js"
import {
  ACCOUNT_SERVICE_ENV_PATH,
  OPERATOR_ENV_PATH,
  REPO_ROOT,
  SANDBOX_ENV_ROOT,
  SANDBOX_ENVELOPE_PATH,
  SANDBOX_MANIFEST_PATH,
} from "./sandboxPaths.js"

/** The L2 address the sandbox NamePortal's attestations name. Nothing deploys there. */
const SANDBOX_NAME_PORTAL_RECIPIENT =
  "0x106814b4dd1ec5074508746b6a1b4b22387112b7bd9d95710b9d6988e79a3f0e"
/** The migration rail admits every NameClaim: a sandbox account can be of a retired deployment. */
const SANDBOX_MIGRATION_CLAIM_DEADLINE = "4294967295"

const readEnvFile = (path: string): Record<string, string> =>
  existsSync(path) ? dotenv.parse(readFileSync(path, "utf8")) : {}

/** The caller's env over the operator's file. */
const operatorEnv = (): NodeJS.ProcessEnv => ({
  ...readEnvFile(OPERATOR_ENV_PATH),
  ...process.env,
})

/** The ClaimFPC's two target inputs. Its address commits to both, so the oxide deploy reads them here too. */
export const claimFpcInputs = (env = operatorEnv()) => ({
  CLAIM_FPC_NAME_PORTAL_RECIPIENT:
    env.CLAIM_FPC_NAME_PORTAL_RECIPIENT || SANDBOX_NAME_PORTAL_RECIPIENT,
  CLAIM_FPC_MIGRATION_CLAIM_DEADLINE:
    env.CLAIM_FPC_MIGRATION_CLAIM_DEADLINE || SANDBOX_MIGRATION_CLAIM_DEADLINE,
})

/** `overrides` win over the caller's env; everything else only fills what the env leaves unset. */
export function deploySandboxContracts(args: string[], overrides: NodeJS.ProcessEnv = {}): void {
  // pnpm forwards the script-arg separator verbatim.
  const passThrough = args.filter((arg) => arg !== "--")
  if (passThrough.some((arg) => arg === "-n" || arg.startsWith("--network"))) {
    throw new Error("deploy:contracts always targets the sandbox; drop --network")
  }
  const env: NodeJS.ProcessEnv = { ...operatorEnv(), ...overrides }
  env.GOOGLE_CLIENT_ID_SANDBOX ||= "local-sandbox-google-client-id"
  env.OXIDE_MANIFEST_URL ||= SANDBOX_MANIFEST_PATH
  // An http manifest cannot be read here; the sandbox's own file names the same fee-token bridge.
  env.OXIDE_PORTAL = sandboxPortal(
    env,
    /^https?:\/\//.test(env.OXIDE_MANIFEST_URL) ? SANDBOX_MANIFEST_PATH : env.OXIDE_MANIFEST_URL,
  )
  Object.assign(env, claimFpcInputs(env))
  env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY ||=
    readEnvFile(ACCOUNT_SERVICE_ENV_PATH).OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
  env.MANIFEST_SLICE_PATH ||= SANDBOX_ENVELOPE_PATH
  env.DEPLOY_SOURCE_COMMIT ||= execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT })
    .toString()
    .trim()

  const require = createRequire(import.meta.url)
  const cli = require.resolve("@obsidion/l2-contracts-deployer/cli")
  execFileSync(
    process.execPath,
    [require.resolve("tsx/cli"), cli, "--network", "sandbox", ...passThrough],
    { cwd: SANDBOX_ENV_ROOT, env, stdio: "inherit" },
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    deploySandboxContracts(process.argv.slice(2))
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === undefined) console.error(error instanceof Error ? error.message : error)
    process.exit(status ?? 1)
  }
}
