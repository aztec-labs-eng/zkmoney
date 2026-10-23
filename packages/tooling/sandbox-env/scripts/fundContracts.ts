/**
 * The deployer's fund run against the local sandbox: tops the slot's FPCs up (or the named ones)
 * without redeploying, with the oxide manifest pointer filled from the sandbox files.
 *
 * Usage: pnpm fund:contracts [--recipient <address>] [--amount <fee juice>]   (other fund flags pass through)
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import dotenv from "dotenv"
import { sandboxPortal } from "./sandboxManifest.js"
import { OPERATOR_ENV_PATH, SANDBOX_ENV_ROOT, SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

const readEnvFile = (path: string): Record<string, string> =>
  existsSync(path) ? dotenv.parse(readFileSync(path, "utf8")) : {}

export function fundSandboxContracts(args: string[], overrides: NodeJS.ProcessEnv = {}): void {
  const passThrough = args.filter((arg) => arg !== "--")
  if (passThrough.some((arg) => arg === "-n" || arg.startsWith("--network"))) {
    throw new Error("fund:contracts always targets the sandbox; drop --network")
  }
  const env: NodeJS.ProcessEnv = { ...readEnvFile(OPERATOR_ENV_PATH), ...process.env, ...overrides }
  env.OXIDE_MANIFEST_URL ||= SANDBOX_MANIFEST_PATH
  env.OXIDE_PORTAL ||= sandboxPortal(env)

  const require = createRequire(import.meta.url)
  const cli = require.resolve("@obsidion/l2-contracts-deployer/fund")
  execFileSync(
    process.execPath,
    [require.resolve("tsx/cli"), cli, "--network", "sandbox", ...passThrough],
    { cwd: SANDBOX_ENV_ROOT, env, stdio: "inherit" },
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    fundSandboxContracts(process.argv.slice(2))
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === undefined) console.error(error instanceof Error ? error.message : error)
    process.exit(status ?? 1)
  }
}
