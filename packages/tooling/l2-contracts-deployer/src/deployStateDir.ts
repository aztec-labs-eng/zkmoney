import { existsSync, mkdirSync, renameSync } from "fs"
import { dirname, relative, resolve as resolvePath } from "node:path"
import { fileURLToPath } from "node:url"
import { BOOTSTRAP_CLAIM_FILE } from "./fpc/bootstrapClaimStore.js"
import { deploymentScope } from "./deploymentScope.js"

const PACKAGE_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..")
const REPO_ROOT = resolvePath(PACKAGE_ROOT, "../../..")
const stateRoot = (path: string) =>
  process.env.SANDBOX_STATE_ROOT
    ? resolvePath(process.env.SANDBOX_STATE_ROOT, relative(REPO_ROOT, path))
    : path
export const DEPLOY_STATE_ROOT = stateRoot(resolvePath(PACKAGE_ROOT, ".deploy-state"))
export const LEGACY_DEPLOY_STATE_ROOTS = [
  stateRoot(resolvePath(REPO_ROOT, "packages/backend/.deploy-state")),
  stateRoot(resolvePath(REPO_ROOT, "packages/backend/address-registry/.deploy-state")),
]
export const RESUME_STATE_FILES = ["state.json", BOOTSTRAP_CLAIM_FILE]

export function resolveDeployStateDir(
  network: string,
  stateRoot: string = DEPLOY_STATE_ROOT,
  legacyRoots: string[] = LEGACY_DEPLOY_STATE_ROOTS,
): string {
  const scope = deploymentScope()
  if (scope) {
    const generation = process.env.MANIFEST_AZTEC_VERSION
    const portal = process.env.OXIDE_PORTAL?.toLowerCase()
    if (
      network !== "testnet" ||
      !/^v[56]$/.test(generation ?? "") ||
      !/^0x[a-f0-9]{40}$/.test(portal ?? "")
    ) {
      throw new Error("Incomplete deployment resume namespace")
    }
    return resolvePath(stateRoot, scope, generation!, portal!, network)
  }
  const stateDir = resolvePath(stateRoot, network)
  for (const file of RESUME_STATE_FILES) {
    const target = resolvePath(stateDir, file)
    const homes = [stateRoot, ...legacyRoots]
      .map((root) => resolvePath(root, network, file))
      .filter((path) => existsSync(path))
    if (homes.length > 1) {
      throw new Error(
        `deploy resume state exists at ${homes.join(" and ")} — inspect and delete the stale ` +
          "copies by hand before deploying",
      )
    }
    const [home] = homes
    if (home && home !== target) {
      mkdirSync(stateDir, { recursive: true })
      renameSync(home, target)
      console.log(`migrated deploy resume state: ${home} → ${target}`)
    }
  }
  return stateDir
}
