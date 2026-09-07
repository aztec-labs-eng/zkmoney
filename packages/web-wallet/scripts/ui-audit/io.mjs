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
export async function runtimeInputs(root, prefixes) {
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
      files.push(await pinnedFile(root, relative))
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
  try { execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: ancestor, stdio: "ignore" }); inRepo = true } catch {}
  requireThat(!inRepo, "Audit output must be outside a repository")
  await mkdir(path.dirname(file), { recursive: true })
  const parent = await realpath(path.dirname(file))
  requireThat(parent === ancestor || parent.startsWith(`${ancestor}${path.sep}`), "Output parent changed while creating directories")
  await writeFile(path.join(parent, path.basename(file)), jsonBytes(value), { flag: "wx" })
}
