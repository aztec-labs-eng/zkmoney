import { type SpawnSyncReturns, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
export const SHA = "a".repeat(40)

/** A contracts envelope, as the deploy writes it, for `network` and the Oxide read `oxide`. */
export const contractsEnvelope = (
  network: string,
  oxide: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) => ({
  network,
  slot: "0.0.3",
  gitSha: SHA,
  oxide,
  contracts: {
    accountFactory: { address: "0x" + "f1".repeat(20) },
    claimFpc: {
      address: "0x" + "0c".repeat(32),
      classId: "0x" + "1c".repeat(32),
      meta: { configHash: "0x" + "3c".repeat(32), policyManifest: { version: 1, entries: [] } },
    },
    paylinkDirect: { classId: "0x" + "2c".repeat(32) },
  },
  vkeys: { zkJwtVkeyHash: "0x" + "2e".repeat(32) },
  ...overrides,
})

export const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
  chmodSync(path, 0o755)
}

/**
 * A scratch directory with `bin/` and `run/`. Its store facts resolve to NONE, so a compose starts
 * from a skeleton and never touches S3; any aws call at all means a script reached past the
 * boundary under test.
 */
export function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  mkdirSync(join(dir, "bin"))
  mkdirSync(join(dir, "run"))
  stub(join(dir, "bin", "read-ssm-facts.sh"), "echo NONE\necho NONE")
  stub(join(dir, "bin", "aws"), 'echo "unexpected aws call: $*" >&2\nexit 1')
  return dir
}

/** Runs a config-profile script on `target` against `dir`'s stubs; an undefined value unsets. */
export function runProfileScript(
  script: string,
  target: string,
  dir: string,
  overrides: Record<string, string | undefined>,
): SpawnSyncReturns<string> {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    MANIFEST_DIR: join(dir, "profiles"),
    READ_SSM_FACTS_BIN: join(dir, "bin", "read-ssm-facts.sh"),
    DEPLOY_TARGETS_DIR: join(dir, "targets"),
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    ...overrides,
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined) env[key] = value
  }
  const path = join(REPO_ROOT, "packages/tooling/deployctl/bash/config_profile", script)
  return spawnSync("bash", [path, target, SHA], { cwd: REPO_ROOT, env, encoding: "utf8" })
}
