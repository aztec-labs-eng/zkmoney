import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  promises as fs,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  chmodSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { gzipSync, gunzipSync } from "node:zlib"

const MAX_ARCHIVE = 256 * 1024 * 1024
const MAX_MANIFEST = 512 * 1024 * 1024
const MAX_ENTRIES = 30_000
export interface Store {
  // null confirms absence; undefined means unavailable or invalid.
  read(key: string): Promise<Buffer | null | undefined>
  write(key: string, buffer: Buffer): Promise<boolean>
}

type Run = (command: string, args: string[], options: { timeout: number }) => Promise<unknown>
type StoreOptions = { writable?: boolean; run?: Run }
type Entry = { path: string; mode: number } & ({ type: "directory" } | { type: "file"; bytes: Buffer })
type PackedEntry = { path: string; type: "directory" | "file"; mode: number; data?: string }
const execute: Run = promisify(execFile)
const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT"
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null
const safePath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 4096 &&
  !/[\\\0:]/.test(value) &&
  value.split("/").every((part) => part && part !== "." && part !== "..")
const inside = (parent: string, path: string) => path === parent || path.startsWith(`${parent}/`)

async function plainAncestors(path: string, root: string) {
  for (let current = resolve(path); ; current = dirname(current)) {
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) throw new Error("symlink store path")
    } catch (error) {
      if (!missing(error)) throw error
    }
    if (current === resolve(root) || current === dirname(current)) break
  }
}

/** Store failures are cache misses; only explicitly trusted callers can publish. */
export function createStore(location?: string, { writable = false, run = execute }: StoreOptions = {}): Store {
  const base = location ?? ""
  const remote = base.startsWith("s3://")
  let unavailable = false
  const valid = base.length > 0 && (!remote || /^s3:\/\/[a-z0-9][a-z0-9.-]*(?:\/[A-Za-z0-9_./-]*)?$/.test(base))
  const object = (key: string) => {
    if (!valid || !safePath(key)) throw new Error("invalid cache location/key")
    return remote ? `${base.replace(/\/+$/, "")}/${key}` : resolve(base, key)
  }
  return {
    async read(key: string) {
      if (unavailable) return undefined
      let temporary: string | undefined
      try {
        let file = object(key)
        if (remote) {
          temporary = await fs.mkdtemp(join(tmpdir(), "ci-cache-read-"))
          const destination = join(temporary, "object")
          try {
            await run("aws", ["s3", "cp", file, destination, "--only-show-errors"], {
              timeout: key.startsWith("artifacts/") ? 30_000 : 5_000,
            })
          } catch (error) {
            if (
              record(error) &&
              typeof error.stderr === "string" &&
              /\(404\)|\bNoSuchKey\b|\bNot Found\b/.test(error.stderr)
            )
              return null
            throw error
          }
          file = destination
        }
        await plainAncestors(file, temporary ?? base)
        const stat = await fs.lstat(file)
        if (!stat.isFile() || stat.size > MAX_ARCHIVE) return undefined
        return await fs.readFile(file)
      } catch (error) {
        if (!remote && missing(error)) return null
        unavailable = true
        return undefined
      } finally {
        if (temporary) await fs.rm(temporary, { recursive: true, force: true }).catch(() => {})
      }
    },
    async write(key: string, buffer: Buffer) {
      if (unavailable || writable !== true || !Buffer.isBuffer(buffer) || buffer.length > MAX_ARCHIVE) return false
      let temporary: string | undefined
      try {
        const target = object(key)
        if (remote) {
          temporary = await fs.mkdtemp(join(tmpdir(), "ci-cache-write-"))
          const source = join(temporary, "object")
          await fs.writeFile(source, buffer, { mode: 0o600 })
          await run("aws", ["s3", "cp", source, target, "--only-show-errors"], { timeout: 30_000 })
        } else {
          await plainAncestors(target, base)
          await fs.mkdir(dirname(target), { recursive: true })
          temporary = `${target}.${randomUUID()}.partial`
          await fs.writeFile(temporary, buffer, { mode: 0o600, flag: "wx" })
          await fs.rename(temporary, target)
        }
        return true
      } catch {
        unavailable = true
        return false
      } finally {
        if (temporary) await fs.rm(temporary, { recursive: true, force: true }).catch(() => {})
      }
    },
  }
}

function outputs(paths: readonly string[]): string[] {
  if (!Array.isArray(paths) || !paths.length) throw new Error("missing output roots")
  const markers = new Set(["dist", "dest", "target", "artifacts", "generated", "abis"])
  const result = [...paths].sort()
  for (const path of result) {
    if (
      !safePath(path) ||
      !/^(packages|vendor)\//.test(path) ||
      path.split("/").some((part) => [".git", ".github", "node_modules"].includes(part)) ||
      !(
        path
          .split("/")
          .slice(2)
          .some((part) => markers.has(part)) || /(?:^|\/)\.?[^/]*tsbuildinfo$/.test(path)
      )
    )
      throw new Error(`unsafe output root: ${path}`)
  }
  for (let i = 0; i < result.length; i++)
    if (result.some((other, j) => i !== j && inside(other.toLowerCase(), result[i].toLowerCase())))
      throw new Error("overlapping output roots")
  return result
}

function statIfPresent(path: string) {
  try {
    return lstatSync(path)
  } catch (error) {
    if (!missing(error)) throw error
  }
}

function noLinks(root: string, path: string, descendants = false): void {
  if (lstatSync(root).isSymbolicLink()) throw new Error("symlink checkout")
  let current = root
  for (const part of path.split("/")) {
    current = join(current, part)
    if (statIfPresent(current)?.isSymbolicLink()) throw new Error(`symlink output: ${path}`)
  }
  if (descendants && statIfPresent(current)?.isDirectory())
    for (const name of readdirSync(current)) noLinks(root, `${path}/${name}`, true)
}

export function packOutputs(root: string, paths: readonly string[]): Buffer {
  const roots = outputs(paths)
  const entries: PackedEntry[] = []
  let size = 0
  const walk = (path: string): void => {
    if (!safePath(path)) throw new Error("unsafe artifact path")
    if (entries.length >= MAX_ENTRIES) throw new Error("too many artifact entries")
    noLinks(root, path)
    const stat = lstatSync(join(root, path))
    const mode = stat.mode & 0o777
    if (stat.isDirectory()) {
      entries.push({ path, type: "directory", mode })
      for (const name of readdirSync(join(root, path)).sort()) walk(`${path}/${name}`)
    } else if (stat.isFile() && stat.nlink === 1) {
      size += stat.size
      if (size > MAX_ARCHIVE) throw new Error("artifact too large")
      entries.push({ path, type: "file", mode, data: readFileSync(join(root, path)).toString("base64") })
    } else throw new Error(`unsupported artifact entry: ${path}`)
  }
  for (const path of roots) walk(path)
  const json = Buffer.from(JSON.stringify({ version: 1, roots, entries }))
  if (json.length > MAX_MANIFEST) throw new Error("manifest too large")
  const buffer = gzipSync(json)
  if (buffer.length > MAX_ARCHIVE) throw new Error("artifact too large")
  return buffer
}

/** Decode and validate everything before touching the checkout. */
export function restoreOutputs(root: string, paths: readonly string[], buffer: Buffer): void {
  const roots = outputs(paths)
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_ARCHIVE) throw new Error("invalid artifact")
  const manifest: unknown = JSON.parse(gunzipSync(buffer, { maxOutputLength: MAX_MANIFEST }).toString("utf8"))
  if (
    !record(manifest) ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.roots) ||
    JSON.stringify(manifest.roots) !== JSON.stringify(roots) ||
    !Array.isArray(manifest.entries) ||
    !manifest.entries.length ||
    manifest.entries.length > MAX_ENTRIES
  )
    throw new Error("invalid manifest")
  const entries = new Map<string, Entry>()
  const folded = new Set<string>()
  let size = 0
  const candidates: unknown[] = manifest.entries
  for (const entry of candidates) {
    const path = record(entry) ? entry.path : undefined
    if (
      !record(entry) ||
      !safePath(path) ||
      !roots.some((root) => inside(root, path)) ||
      path.split("/").some((part) => [".git", ".github", "node_modules"].includes(part)) ||
      folded.has(path.toLowerCase()) ||
      (entry.type !== "file" && entry.type !== "directory") ||
      typeof entry.mode !== "number" ||
      !Number.isInteger(entry.mode) ||
      entry.mode < 0 ||
      entry.mode > 0o777 ||
      (entry.type === "directory" && (entry.mode & 0o700) !== 0o700)
    )
      throw new Error("unsafe artifact entry")
    if (entry.type === "file") {
      if (typeof entry.data !== "string" || entry.data.length % 4) throw new Error("invalid artifact data")
      const bytes = Buffer.from(entry.data, "base64")
      if (bytes.toString("base64") !== entry.data) throw new Error("invalid base64")
      size += bytes.length
      if (size > MAX_ARCHIVE) throw new Error("artifact too large")
      entries.set(path, { path: path, type: "file", mode: entry.mode, bytes })
    } else {
      if (entry.data !== undefined) throw new Error("directory has data")
      entries.set(path, { path: path, type: "directory", mode: entry.mode })
    }
    folded.add(path.toLowerCase())
  }
  for (const path of roots) {
    if (!entries.has(path)) throw new Error("incomplete artifact")
    noLinks(root, path, true)
  }
  for (const [path] of entries) {
    if (!roots.includes(path) && entries.get(path.slice(0, path.lastIndexOf("/")))?.type !== "directory")
      throw new Error("missing/conflicting artifact parent")
  }
  const stage = mkdtempSync(join(root, ".ci-cache-restore-"))
  try {
    for (const entry of [...entries.values()].sort((a, b) => a.path.split("/").length - b.path.split("/").length)) {
      const target = join(stage, entry.path)
      if (entry.type === "directory") mkdirSync(target, { recursive: true })
      else {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, entry.bytes, { mode: entry.mode })
      }
    }
    for (const entry of [...entries.values()].sort((a, b) => b.path.split("/").length - a.path.split("/").length))
      chmodSync(join(stage, entry.path), entry.mode)
    for (const path of roots) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      rmSync(join(root, path), { recursive: true, force: true })
      renameSync(join(stage, path), join(root, path))
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
