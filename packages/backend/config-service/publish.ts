// Config-registry publisher: package an entry source into a published config
// document and deploy it. An entry (`entries/<env>.json`, human/pipeline
// maintained) is validated, stamped with publish metadata (schemaVersion,
// monotonic sequence, publishedAt), and written as an immutable snapshot plus
// a mutable pointer:
//
//   {target}/v1/{env}/{sequence}.json   snapshot — cache forever
//   {target}/v1/{env}.json              pointer  — short cache, what clients fetch
//
// Snapshot is written before the pointer so the pointer never references a
// missing object. The sequence comes from the currently-published pointer
// (absent → starts at 1); publishing over an unreadable pointer requires an
// explicit --sequence so a corrupted target can't silently reset the counter.
//
// Targets: a local directory (dev/tests, served by serve.ts) or s3://bucket
// [/prefix] via the aws CLI, with an optional CloudFront invalidation of the
// pointer path.
//
//   pnpm publish:entry -- --entry entries/staging.json --target s3://zk-money-config \
//     --distribution-id E123ABC
//   pnpm publish:entry -- --entry entries/staging.json --target ./out

import { execFile } from "child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { dirname, join } from "path"
import { pathToFileURL } from "url"
import { promisify } from "util"
import {
  CONFIG_SCHEMA_VERSION,
  parseConfigDocument,
  parseConfigEntry,
  pointerKey,
  snapshotKey,
  type ConfigDocument,
} from "@obsidion/config-registry/schema"

const execFileAsync = promisify(execFile)

export type PublishTarget =
  | { kind: "dir"; root: string }
  | { kind: "s3"; bucket: string; prefix: string }

export function parseTarget(raw: string): PublishTarget {
  if (raw.startsWith("s3://")) {
    const rest = raw.slice("s3://".length)
    const slash = rest.indexOf("/")
    const bucket = slash === -1 ? rest : rest.slice(0, slash)
    const prefix = slash === -1 ? "" : rest.slice(slash + 1).replace(/\/+$/, "")
    if (!bucket) throw new Error(`invalid s3 target: ${raw}`)
    return { kind: "s3", bucket, prefix }
  }
  return { kind: "dir", root: raw }
}

function s3Uri(target: Extract<PublishTarget, { kind: "s3" }>, key: string): string {
  return `s3://${target.bucket}/${target.prefix ? `${target.prefix}/` : ""}${key}`
}

/** IO seam so tests can publish without a filesystem/aws dependency. */
export interface PublishIo {
  /** Body of the object at key, or null when it doesn't exist. */
  readObject(target: PublishTarget, key: string): Promise<string | null>
  writeObject(target: PublishTarget, key: string, body: string, cacheControl: string): Promise<void>
  invalidate(distributionId: string, paths: string[]): Promise<void>
}

export const defaultIo: PublishIo = {
  async readObject(target, key) {
    if (target.kind === "dir") {
      try {
        return await readFile(join(target.root, key), "utf8")
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null
        throw err
      }
    }
    try {
      const { stdout } = await execFileAsync("aws", ["s3", "cp", s3Uri(target, key), "-"], {
        maxBuffer: 8 * 1024 * 1024,
      })
      return stdout
    } catch (err) {
      const message = String((err as Error).message)
      if (/NoSuchKey|Not Found|404|does not exist/i.test(message)) return null
      throw err
    }
  },

  async writeObject(target, key, body, cacheControl) {
    if (target.kind === "dir") {
      const path = join(target.root, key)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, body)
      return
    }
    const dir = await mkdtemp(join(tmpdir(), "config-publish-"))
    try {
      const tmp = join(dir, "doc.json")
      await writeFile(tmp, body)
      await execFileAsync("aws", [
        "s3",
        "cp",
        tmp,
        s3Uri(target, key),
        "--content-type",
        "application/json",
        "--cache-control",
        cacheControl,
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },

  async invalidate(distributionId, paths) {
    await execFileAsync("aws", [
      "cloudfront",
      "create-invalidation",
      "--distribution-id",
      distributionId,
      "--paths",
      ...paths,
    ])
  },
}

const SNAPSHOT_CACHE = "public, max-age=31536000, immutable"
const POINTER_CACHE = "public, max-age=60"

export interface PublishOptions {
  /** Path to the entry source file. */
  entryPath: string
  /** Local directory or s3://bucket[/prefix]. */
  target: string
  /** Assert the entry's env matches (guards against publishing to the wrong slot). */
  env?: string
  /** CloudFront distribution to invalidate the pointer path on (s3 targets). */
  distributionId?: string
  /** Explicit sequence override — required when the current pointer is unreadable. */
  sequence?: number
  /** Validate and report without writing. */
  dryRun?: boolean
  now?: () => Date
  io?: PublishIo
}

export interface PublishResult {
  document: ConfigDocument
  pointerKey: string
  snapshotKey: string
}

export async function publishConfig(options: PublishOptions): Promise<PublishResult> {
  const io = options.io ?? defaultIo
  const target = parseTarget(options.target)

  const entry = parseConfigEntry(JSON.parse(await readFile(options.entryPath, "utf8")))
  if (options.env !== undefined && entry.env !== options.env) {
    throw new Error(`entry env "${entry.env}" does not match --env "${options.env}"`)
  }

  const pKey = pointerKey(entry.env)
  let sequence = options.sequence
  if (sequence === undefined) {
    const currentRaw = await io.readObject(target, pKey)
    if (currentRaw === null) {
      sequence = 1
    } else {
      let current: ConfigDocument
      try {
        current = parseConfigDocument(JSON.parse(currentRaw))
      } catch (err) {
        throw new Error(
          `current pointer ${pKey} is unreadable (${(err as Error).message}); ` +
            `pass an explicit --sequence to publish over it`,
        )
      }
      sequence = current.sequence + 1
    }
  }

  const document = parseConfigDocument({
    schemaVersion: CONFIG_SCHEMA_VERSION,
    sequence,
    publishedAt: (options.now ?? (() => new Date()))().toISOString(),
    ...entry,
  })
  const body = JSON.stringify(document, null, 2) + "\n"
  const sKey = snapshotKey(entry.env, sequence)

  if (!options.dryRun) {
    await io.writeObject(target, sKey, body, SNAPSHOT_CACHE)
    await io.writeObject(target, pKey, body, POINTER_CACHE)
    if (options.distributionId && target.kind === "s3") {
      await io.invalidate(options.distributionId, [`/${pKey}`])
    }
  }

  return { document, pointerKey: pKey, snapshotKey: sKey }
}

function parseArgs(argv: string[]): PublishOptions {
  const options: Partial<PublishOptions> & { dryRun?: boolean } = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const next = () => {
      const value = argv[++i]
      if (value === undefined) throw new Error(`missing value for ${flag}`)
      return value
    }
    switch (flag) {
      case "--": // pnpm forwards the script-args separator literally
        break
      case "--entry":
        options.entryPath = next()
        break
      case "--target":
        options.target = next()
        break
      case "--env":
        options.env = next()
        break
      case "--distribution-id":
        options.distributionId = next()
        break
      case "--sequence":
        options.sequence = Number(next())
        break
      case "--dry-run":
        options.dryRun = true
        break
      default:
        throw new Error(`unknown flag ${flag}`)
    }
  }
  if (!options.entryPath || !options.target) {
    throw new Error(
      "usage: publish.ts --entry <file> --target <dir|s3://bucket[/prefix]> " +
        "[--env <name>] [--distribution-id <id>] [--sequence <n>] [--dry-run]",
    )
  }
  return options as PublishOptions
}

async function main() {
  const result = await publishConfig(parseArgs(process.argv.slice(2)))
  console.log(
    `published env=${result.document.env} sequence=${result.document.sequence} ` +
      `snapshot=${result.snapshotKey} pointer=${result.pointerKey}`,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
