import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import dotenv from "dotenv"
import { newestPortal, readSandboxManifest, sandboxPortal } from "./sandboxManifest.js"
import {
  ACCOUNT_SERVICE_ENV_PATH,
  OPERATOR_ENV_PATH,
  REPO_ROOT,
  SANDBOX_ENV_ROOT,
  SANDBOX_ENVELOPE_PATH,
  SANDBOX_MANIFEST_PATH,
} from "./sandboxPaths.js"

const readEnvFile = (path: string): Record<string, string> =>
  existsSync(path) ? dotenv.parse(readFileSync(path, "utf8")) : {}

export function deploySandboxContracts(args: string[], overrides: NodeJS.ProcessEnv = {}): void {
  const passThrough = args.filter((arg) => arg !== "--")
  if (passThrough.some((arg) => arg === "-n" || arg.startsWith("--network"))) {
    throw new Error("deploy:contracts always targets the sandbox; drop --network")
  }
  const env: NodeJS.ProcessEnv = { ...readEnvFile(OPERATOR_ENV_PATH), ...process.env, ...overrides }
  env.GOOGLE_CLIENT_ID_SANDBOX ||= "local-sandbox-google-client-id"
  env.OXIDE_MANIFEST_URL ||= SANDBOX_MANIFEST_PATH
  env.OXIDE_PORTAL ||= /^https?:\/\//.test(env.OXIDE_MANIFEST_URL)
    ? sandboxPortal(env)
    : newestPortal(readSandboxManifest(env.OXIDE_MANIFEST_URL))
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
