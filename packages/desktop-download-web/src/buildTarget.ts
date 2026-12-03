/** The deployment a build is for. Only `production` reads mainnet and refuses review comments. */
export type BuildTarget = "production" | "staging" | "preview"

const TARGETS: readonly BuildTarget[] = ["production", "staging", "preview"]

/**
 * Reads `DOWNLOAD_WEB_TARGET`. Unset is a local or CI check build, which builds as a preview. Any
 * other value fails the build, so a misspelled production target cannot ship testnet data.
 */
export function buildTarget(env: Record<string, string | undefined>): BuildTarget {
  const value = env.DOWNLOAD_WEB_TARGET
  if (value === undefined) return "preview"
  const target = TARGETS.find((t) => t === value)
  if (!target) {
    throw new Error(`DOWNLOAD_WEB_TARGET must be one of ${TARGETS.join(", ")}, not "${value}"`)
  }
  return target
}
