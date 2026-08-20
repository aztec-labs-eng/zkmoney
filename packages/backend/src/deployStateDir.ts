import { existsSync, mkdirSync, renameSync } from "fs"
import { dirname, resolve as resolvePath } from "node:path"
import { fileURLToPath } from "node:url"

const BACKEND_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..")
export const DEPLOY_STATE_ROOT = resolvePath(BACKEND_ROOT, ".deploy-state")
/** Pre-relocation home of the resume state — migrated, never read in place. */
export const LEGACY_DEPLOY_STATE_ROOT = resolvePath(BACKEND_ROOT, "address-registry/.deploy-state")

/**
 * The per-network state dir, with a one-time file-level migration from the legacy location. A
 * bridge claim lives off-chain in state.json between "bridged on L1" and "claimed on L2" — a
 * machine holding legacy state must carry it over, and finding state in BOTH homes is ambiguous
 * (never guess which claim record is live). The root overrides exist for tests.
 */
export function resolveDeployStateDir(
  network: string,
  stateRoot: string = DEPLOY_STATE_ROOT,
  legacyRoot: string = LEGACY_DEPLOY_STATE_ROOT,
): string {
  const stateDir = resolvePath(stateRoot, network)
  const legacyFile = resolvePath(legacyRoot, network, "state.json")
  const stateFile = resolvePath(stateDir, "state.json")
  if (existsSync(legacyFile)) {
    if (existsSync(stateFile)) {
      throw new Error(
        `deploy resume state exists at both ${legacyFile} and ${stateFile} — inspect and delete ` +
          "the stale one by hand before deploying",
      )
    }
    mkdirSync(stateDir, { recursive: true })
    renameSync(legacyFile, stateFile)
    console.log(`migrated deploy resume state: ${legacyFile} → ${stateFile}`)
  }
  return stateDir
}
