import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]
const markerRoot = ".context/ci-test-cache"

// Git's index is the source checkout that CI builds. In particular, a gitlink records the pinned
// Oxide commit without walking its generated or untracked build output.
export function trackedEntries(raw) {
  return raw
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const match = /^(\d+) ([0-9a-f]+) 0\t(.+)$/s.exec(record)
      if (!match) throw new Error(`unexpected git index entry: ${record}`)
      return { mode: match[1], oid: match[2], path: match[3] }
    })
}

export function packageClosure(name, projects) {
  const byName = new Map(projects.map((project) => [project.name, project]))
  if (!byName.has(name)) throw new Error(`test cache package is not in the workspace: ${name}`)
  const seen = new Set()
  const visit = (packageName) => {
    if (seen.has(packageName)) return
    seen.add(packageName)
    const manifest = byName.get(packageName).manifest
    for (const field of dependencyFields) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        if (byName.has(dependency)) visit(dependency)
      }
    }
  }
  visit(name)
  return seen
}

function globalInput(path) {
  // Some canonical tests read outside their owning package (for example the backend reads the
  // Terraform secrets manifest). Include every otherwise unowned tracked file. Only the nested
  // mobile workspace has a separate toolchain and cannot be imported by root packages.
  return !path.startsWith("packages/mobile/")
}

export function testCacheKey(task, projects, entries, runtime = {}, options = {}) {
  const closure = packageClosure(task.package, projects)
  const owners = [...projects].sort((a, b) => b.path.length - a.path.length)
  const hash = createHash("sha256")
  const prefix = options.prefix ?? "canonical-test-v1"
  for (const value of [
    prefix,
    task.package,
    task.command,
    runtime.platform ?? process.platform,
    runtime.arch ?? process.arch,
    runtime.nodeVersion ?? process.version,
  ])
    hash.update(`${value}\0`)

  let ownManifestFound = false
  for (const entry of [...entries].sort((a, b) => a.path.localeCompare(b.path))) {
    const owner = owners.find(({ path }) => entry.path.startsWith(`${path}/`))
    if (!(owner ? closure.has(owner.name) : globalInput(entry.path))) continue
    if (options.includeEntry && !options.includeEntry(entry)) continue
    if (entry.path === `${task.path}/package.json`) ownManifestFound = true
    hash.update(`${entry.path}\0${entry.mode}\0${entry.oid}\0`)
  }
  if (!ownManifestFound) throw new Error(`test cache has no tracked manifest for ${task.package}`)
  const packageId = createHash("sha256").update(task.package).digest("hex").slice(0, 16)
  return `${prefix}-${packageId}-${hash.digest("hex")}`
}

export function markerPath(packageName) {
  const packageId = createHash("sha256").update(packageName).digest("hex").slice(0, 16)
  return `${markerRoot}/${packageId}.json`
}

export function gitIndexEntries(repoRoot) {
  return trackedEntries(
    execFileSync("git", ["ls-files", "--stage", "-z"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  )
}

async function mapLimited(items, limit, callback) {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await callback(items[next++])
    }),
  )
}

// Cache operations are an optimization. A failed lookup runs the test; a failed save still leaves
// the passing test result valid. Only an exact hit with a matching marker can skip execution.
export async function runCachedTests(
  tasks,
  { projects, repoRoot, cache, run, log = console.log, entries },
) {
  if (tasks.length === 0) return
  try {
    entries ??= gitIndexEntries(repoRoot)
  } catch (error) {
    log(`test cache input lookup failed: ${error.message}`)
    await run(tasks)
    return
  }
  const misses = []
  const keys = new Map()

  await mapLimited(tasks, 4, async (task) => {
    let key
    try {
      key = testCacheKey(task, projects, entries)
      keys.set(task.package, key)
      const marker = markerPath(task.package)
      const restored = await cache.restoreCache([marker], key)
      if (restored === key) {
        const content = JSON.parse(readFileSync(resolve(repoRoot, marker), "utf8"))
        if (content.key === key && content.package === task.package) {
          log(`test cache hit: ${task.package}`)
          return
        }
      }
    } catch (error) {
      log(`test cache lookup failed for ${task.package}: ${error.message}`)
    }
    log(`test cache miss: ${task.package}`)
    misses.push(task)
  })

  if (misses.length === 0) return
  await run(misses)

  await mapLimited(misses, 4, async (task) => {
    const key = keys.get(task.package)
    if (!key) return
    const marker = markerPath(task.package)
    try {
      mkdirSync(dirname(resolve(repoRoot, marker)), { recursive: true })
      writeFileSync(resolve(repoRoot, marker), JSON.stringify({ key, package: task.package }))
      await cache.saveCache([marker], key)
      log(`test cache saved: ${task.package}`)
    } catch (error) {
      log(`test cache save failed for ${task.package}: ${error.message}`)
    }
  })
}
