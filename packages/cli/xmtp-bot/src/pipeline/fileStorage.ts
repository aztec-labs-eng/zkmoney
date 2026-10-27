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
import type { KvOp, KvStore } from "@obsidion/front-core/dist/engine/kv.js"
import { batch } from "@obsidion/front-core/dist/engine/store.js"
import type { ResolvedConfig } from "../config.ts"

/**
 * File-backed `IStorageAdapter`: one JSON map per identity, atomic rename on write.
 * Backs every front-core store the bot mounts (contacts, activity, requests,
 * issued connects, driver cursors). `kv` is a synchronous view of the same map, and
 * `backend` an async one.
 */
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

export class FileStorageAdapter implements IStorageAdapter {
  private map: Record<string, string>
  readonly kv: KvStore
  readonly backend: DatabaseBackend
  /** The one writer over `backend`. */
  readonly db: Database

  constructor(private readonly path: string) {
    this.map = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
    this.kv = this.createKv()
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

  /** Writes land in the file before the call returns, so every write is durable. */
  private createKv(): KvStore {
    let staged: Map<string, string | null> | undefined
    const listeners = new Set<(ops: readonly KvOp[]) => void>()
    const save = (ops: readonly KvOp[]) => {
      this.apply(ops)
      batch(() => {
        for (const listener of [...listeners]) listener(ops)
      })
    }
    const write = (ops: readonly KvOp[]) => {
      if (!staged) return save(ops)
      for (const [key, value] of ops) staged.set(key, value)
    }
    /** A failed background write is dropped and logged, as the wallet's store does. */
    const background = (ops: readonly KvOp[]) => {
      try {
        write(ops)
      } catch (e) {
        console.error("[fileStorage] write failed:", e)
      }
    }
    return {
      getItem: (key) => (staged?.has(key) ? (staged.get(key) as string | null) : (this.map[key] ?? null)),
      keys: () => {
        const keys = new Set(Object.keys(this.map))
        for (const [key, value] of staged ?? []) {
          if (value === null) keys.delete(key)
          else keys.add(key)
        }
        return [...keys]
      },
      setItem: (key, value) => background([[key, value]]),
      removeItem: (key) => background([[key, null]]),
      commitTransaction: async (ops) => write(ops),
      batch: (fn) => {
        if (staged) {
          fn()
          return Promise.resolve()
        }
        const pending = new Map<string, string | null>()
        staged = pending
        try {
          fn()
        } finally {
          staged = undefined
        }
        try {
          save([...pending])
          return Promise.resolve()
        } catch (e) {
          return Promise.reject(e)
        }
      },
      onCommit: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  }

  /** Memory takes the writes only once the file holds them, so a failed write leaves neither. */
  private apply(ops: readonly KvOp[]): void {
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
