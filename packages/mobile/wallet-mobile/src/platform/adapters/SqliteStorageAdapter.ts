import { open } from "@op-engineering/op-sqlite"
import type { IStorageAdapter } from "@obsidion/front-core"

type SQLiteDB = ReturnType<typeof open>

/**
 * Generic sqlite-backed KV adapter, one row per key. Uses its own DB file,
 * separate from the PXE's aztec_kv.sqlite, so PXE wipes and re-syncs never
 * clear app settings. Complements AsyncStorageAdapter (which keeps its
 * existing consumers) rather than replacing it: no silent in-memory fallback
 * (a failed write throws), and a dedicated file keeps settings out of the
 * blast radius of `AsyncStorage.clear()`. Not config-specific: other
 * front-core storages can migrate onto it without new plumbing. No `watch`:
 * the app is a single JS runtime with no external writer.
 */
export class SqliteStorageAdapter implements IStorageAdapter {
  private dbPromise?: Promise<SQLiteDB>

  constructor(private dbName = "obsidion_config.sqlite") {}

  private db(): Promise<SQLiteDB> {
    return (this.dbPromise ??= this.openDb())
  }

  private async openDb(): Promise<SQLiteDB> {
    const db = open({ name: this.dbName })
    await db.execute("CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    return db
  }

  async getItem(key: string): Promise<string | null> {
    const db = await this.db()
    const { rows } = await db.execute("SELECT value FROM kv WHERE key=?", [key])
    const value = rows[0]?.value
    return typeof value === "string" ? value : null
  }

  async setItem(key: string, value: string): Promise<void> {
    const db = await this.db()
    await db.execute("INSERT OR REPLACE INTO kv(key,value) VALUES(?,?)", [key, value])
  }

  async removeItem(key: string): Promise<void> {
    const db = await this.db()
    await db.execute("DELETE FROM kv WHERE key=?", [key])
  }

  async clear(): Promise<void> {
    const db = await this.db()
    await db.execute("DELETE FROM kv")
  }
}
