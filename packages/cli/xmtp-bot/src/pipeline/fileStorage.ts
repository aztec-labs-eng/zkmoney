import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { IStorageAdapter } from "@obsidion/front-core/dist/core/storages/adapter.js"
import {
  openDatabase,
  type Database,
  type DatabaseBackend,
  type Op,
} from "@obsidion/front-core/dist/engine/database.js"
import { selectRange } from "@obsidion/front-core/dist/engine/memoryBackend.js"
import type { ResolvedConfig } from "../config.ts"

/** A `DatabaseBackend` over a JSON map whose `apply` saves the file before memory takes it. */
export function fileBackend(file: {
  entries(): Readonly<Record<string, string>>
  apply(ops: readonly Op[]): void
}): DatabaseBackend {
  const read = (key: string) => {
    const entries = file.entries()
    return Object.hasOwn(entries, key) ? entries[key] : undefined
  }
  return {
    get: async (key) => read(key),
    getMany: async (keys) => keys.map(read),
    range: async (prefix, opts) => selectRange(Object.entries(file.entries()), prefix, opts),
    apply: async (ops) => file.apply(ops),
  }
}

/** The bot's per-identity store file (same layout as the identity dir). */
export function botStorage(config: ResolvedConfig, tag: string): FileStorageAdapter {
  return new FileStorageAdapter(join(config.home, config.network, tag, "store.json"))
}

/**
 * File-backed `IStorageAdapter`: one JSON map per identity, atomic rename on write. Backs every
 * front-core store the bot mounts (contacts, activity, requests, issued connects, driver cursors);
 * `backend` is the same map, async, and `db` its one writer.
 */
export class FileStorageAdapter implements IStorageAdapter {
  private map: Record<string, string>
  readonly backend: DatabaseBackend
  /** The one writer over `backend`. */
  readonly db: Database

  constructor(private readonly path: string) {
    this.map = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
    this.backend = fileBackend({ entries: () => this.map, apply: (ops) => this.apply(ops) })
    this.db = openDatabase(this.backend)
  }

  async getItem(key: string): Promise<string | null> {
    return this.map[key] ?? null
  }

  async setItem(key: string, value: string): Promise<void> {
    this.apply([[key, value]])
  }

  async removeItem(key: string): Promise<void> {
    this.apply([[key, null]])
  }

  async clear(): Promise<void> {
    this.flush({})
    this.map = {}
  }

  /** Memory takes the writes only once the file holds them, so a failed write leaves neither. */
  private apply(ops: readonly Op[]): void {
    const next = { ...this.map }
    for (const [key, value] of ops) {
      if (value === null) delete next[key]
      else next[key] = value
    }
    this.flush(next)
    this.map = next
  }

  private flush(map: Record<string, string>): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, JSON.stringify(map, null, 2))
    renameSync(tmp, this.path)
  }
}
