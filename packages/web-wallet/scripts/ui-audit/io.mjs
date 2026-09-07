import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { readFile, realpath, readdir, lstat, mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
export const jsonBytes = (value) => `${JSON.stringify(value, null, 2)}\n`
export const requireThat = (condition, message) => { if (!condition) throw new Error(message) }
export const nonempty = (value) => typeof value === "string" && value.trim().length > 0
export const isHash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
export const isCommit = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value)

export async function readJson(file) {
  const bytes = await readFile(file)
  return { value: JSON.parse(bytes), sha256: hash(bytes), path: await realpath(file) }
}

export function relativeFile(value) {
  requireThat(nonempty(value) && !path.isAbsolute(value) && !value.split(/[\\/]/).some((part) => ["..", ".", ""].includes(part)), `Expected a relative file path: ${value}`)
  return value
}

export async function fileRecord(file) {
  const resolved = await realpath(file)
  const bytes = await readFile(resolved)
  return { path: resolved, sha256: hash(bytes), bytes: bytes.length }
}

export async function pinnedFile(root, relative) {
  relativeFile(relative)
  const base = await realpath(root)
  const record = await fileRecord(path.join(base, relative))
  requireThat(record.path.startsWith(`${base}${path.sep}`), `Input resolves outside its root: ${relative}`)
  return { path: relative, sha256: record.sha256, bytes: record.bytes }
}

export function gitSource(root) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
  requireThat(git("rev-parse", "--show-toplevel") === root, "Worktree must be the repository root")
  requireThat(git("status", "--porcelain", "--untracked-files=all") === "", "Audit capture requires a clean worktree")
  return { commit: git("rev-parse", "HEAD"), tree: git("rev-parse", "HEAD^{tree}"), branch: git("branch", "--show-current") }
}

export function trackedInputs(root, prefixes) {
  requireThat(Array.isArray(prefixes) && prefixes.length > 0, "Declare fixture/input paths")
  for (const prefix of prefixes) relativeFile(prefix)
  const files = execFileSync("git", ["ls-files", "-z", "--", ...prefixes], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean)
  requireThat(files.length > 0, "No tracked fixture/input files found")
  for (const prefix of prefixes) requireThat(files.some((file) => file === prefix || file.startsWith(`${prefix}/`)), `No tracked input matches ${prefix}`)
  return [...new Set(files)].sort()
}

// Compiled workspace packages are ignored by git, so their bytes need a separate record.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
  return value
}

export function runtimeIdentity(bytes, file) {
  const sha256 = hash(bytes)
  if (file.endsWith(".json") || file.endsWith(".json.bak")) {
    let value
    try { value = JSON.parse(bytes) } catch (error) { throw new Error(`Invalid runtime JSON ${file}: ${error.message}`, { cause: error }) }
    if (value && typeof value === "object" && typeof value.noir_version === "string" && value.file_map && typeof value.file_map === "object" && !Array.isArray(value.file_map)) {
      // Noir diagnostic paths embed the build checkout. Preserve sources, bytecode and every
      // other field; retain the unmodified file hash alongside this portable comparison hash.
      for (const entry of Object.values(value.file_map)) if (entry && typeof entry === "object") delete entry.path
      return { identitySha256: hash(JSON.stringify(canonical(value))), normalization: "noir-file-map-paths-v1" }
    }
  }
  return { identitySha256: sha256, normalization: "none" }
}

export const runtimeIdentities = (records) => records.map(({ path, identitySha256, normalization }) => ({ path, identitySha256, normalization })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

export async function runtimeInputs(root, prefixes) {
  requireThat(Array.isArray(prefixes) && prefixes.length > 0, "Declare non-empty runtime input roots")
  for (const prefix of prefixes) relativeFile(prefix)
  const files = []
  async function walk(relative) {
    relativeFile(relative)
    const entry = path.join(root, relative)
    const stat = await lstat(entry)
    requireThat(!stat.isSymbolicLink(), `Runtime input must be a private copy: ${relative}`)
    if (stat.isDirectory()) {
      const entries = await readdir(entry)
      requireThat(entries.length > 0, `Empty runtime input: ${relative}`)
      for (const name of entries.sort()) await walk(`${relative}/${name}`)
    } else {
      requireThat(stat.isFile(), `Unsupported runtime input: ${relative}`)
      files.push({ ...await pinnedFile(root, relative), ...runtimeIdentity(await readFile(entry), relative) })
    }
  }
  for (const prefix of prefixes) await walk(prefix)
  return files
}

export async function writeNewJson(file, value) {
  requireThat(path.isAbsolute(file), "Output must be an absolute path under /tmp")
  let ancestor = path.dirname(file)
  for (;;) {
    try { ancestor = await realpath(ancestor); break }
    catch (error) {
      if (error.code !== "ENOENT") throw error
      ancestor = path.dirname(ancestor)
    }
  }
  requireThat(ancestor === "/tmp" || ancestor.startsWith("/tmp/"), "Audit output must be under /tmp")
  // Check before creating directories, including when the checkout itself lives under /tmp.
  let inRepo = false
  try { execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: ancestor, stdio: "ignore" }); inRepo = true } catch {}
  requireThat(!inRepo, "Audit output must be outside a repository")
  await mkdir(path.dirname(file), { recursive: true })
  const parent = await realpath(path.dirname(file))
  requireThat(parent === ancestor || parent.startsWith(`${ancestor}${path.sep}`), "Output parent changed while creating directories")
  await writeFile(path.join(parent, path.basename(file)), jsonBytes(value), { flag: "wx" })
}

export async function externalFileRecord(file) {
  requireThat(path.isAbsolute(file), "External evidence requires an absolute path")
  const record = await fileRecord(file)
  requireThat(record.path.startsWith("/tmp/"), "External evidence must be under /tmp")
  let inRepo = false
  try { execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: path.dirname(record.path), stdio: "ignore" }); inRepo = true } catch {}
  requireThat(!inRepo, "External evidence must be outside a repository")
  return record
}
