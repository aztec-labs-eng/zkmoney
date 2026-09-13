import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

/** Compiler sources live outside the repository and are covered by compiler/dependency pins. */
function externalSource(path: string): boolean {
  return path.startsWith("std/") || /\/(?:nargo|\.nargo)\/github\.com\//.test(path)
}

function within(root: string, path: string): boolean {
  const suffix = relative(root, path)
  return suffix !== "" && suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix)
}

/**
 * Check every repository source embedded in an archive against THIS checkout. Absolute paths in
 * file_map describe the compiler's machine, never a source file we should read. The packages/
 * suffix also includes local contract libraries outside circuits/. Unknown mappings fail closed;
 * accepting an empty or partially resolvable map would make stale archives appear current.
 */
export function assertCircuitSourcesCurrent(fileMap: unknown, repositoryRoot: string): number {
  if (!fileMap || typeof fileMap !== "object" || Array.isArray(fileMap)) {
    throw new Error("Invalid circuit file_map")
  }
  const root = realpathSync(repositoryRoot)
  const checked = new Set<string>()
  for (const [id, value] of Object.entries(fileMap)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`Invalid circuit source entry ${id}`)
    }
    const { path: original, source } = value as { path?: unknown; source?: unknown }
    if (typeof original !== "string" || typeof source !== "string") {
      throw new Error(`Invalid circuit source entry ${id}`)
    }
    const path = original.replaceAll("\\", "/")
    if (
      !path.endsWith(".nr") ||
      path.includes("\0") ||
      path.split("/").some((part) => part === "." || part === "..")
    ) {
      throw new Error(`Invalid circuit source mapping: ${original}`)
    }

    // Downloaded dependencies can themselves contain packages/. They remain external sources.
    if (externalSource(path)) continue
    const marker = "/packages/"
    const at = path.lastIndexOf(marker)
    const suffix = path.startsWith("packages/") ? path : at >= 0 ? path.slice(at + 1) : null
    if (!suffix) throw new Error(`Unmapped circuit source: ${original}`)
    if (checked.has(suffix)) throw new Error(`Duplicate circuit source mapping: ${suffix}`)

    const local = resolve(root, suffix)
    if (!within(root, local)) throw new Error(`Invalid circuit source mapping: ${original}`)
    let actual: string
    try {
      actual = realpathSync(local)
    } catch {
      throw new Error(`Missing repository circuit source: ${suffix}`)
    }
    if (!within(root, actual))
      throw new Error(`Circuit source resolves outside this checkout: ${suffix}`)
    if (readFileSync(actual, "utf8") !== source) {
      throw new Error(`Stale circuit source: ${suffix} — run pnpm build:circuits`)
    }
    checked.add(suffix)
  }
  if (!checked.size) throw new Error("No repository circuit sources were checked")
  return checked.size
}
