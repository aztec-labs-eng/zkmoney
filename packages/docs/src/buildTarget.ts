export type BuildTarget = "production" | "staging" | "preview"

const TARGETS: readonly BuildTarget[] = ["production", "staging", "preview"]

export function buildTarget(env: Record<string, string | undefined>): BuildTarget {
  const value = env.DOWNLOAD_WEB_TARGET
  if (value === undefined) return "preview"
  const target = TARGETS.find((t) => t === value)
  if (!target) {
    throw new Error(`DOWNLOAD_WEB_TARGET must be one of ${TARGETS.join(", ")}, not "${value}"`)
  }
  return target
}
