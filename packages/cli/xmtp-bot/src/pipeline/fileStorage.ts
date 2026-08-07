import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { IStorageAdapter } from "@obsidion/front-core/dist/core/storages/adapter.js"
import type { ResolvedConfig } from "../config.ts"

/**
 * File-backed `IStorageAdapter`: one JSON map per identity, atomic rename on write.
 * Backs every front-core store the bot mounts (contacts, transactions, requests,
 * issued connects, driver cursors).
 */
/** The bot's per-identity store file (same layout as the identity dir). */
export function botStorage(config: ResolvedConfig, tag: string): FileStorageAdapter {
  return new FileStorageAdapter(join(config.home, config.network, tag, "store.json"))
}

export class FileStorageAdapter implements IStorageAdapter {
  private map: Record<string, string>

  constructor(private readonly path: string) {
    this.map = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
  }

  async getItem(key: string): Promise<string | null> {
    return this.map[key] ?? null
  }

  async setItem(key: string, value: string): Promise<void> {
    this.map[key] = value
    this.flush()
  }

  async removeItem(key: string): Promise<void> {
    delete this.map[key]
    this.flush()
  }

  async clear(): Promise<void> {
    this.map = {}
    this.flush()
  }

  private flush(): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const tmp = `${this.path}.tmp`
    writeFileSync(tmp, JSON.stringify(this.map, null, 2))
    renameSync(tmp, this.path)
  }
}
