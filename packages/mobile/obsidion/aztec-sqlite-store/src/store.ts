/**
 * SQLite KV Store implementation using OP-SQLite for React Native
 */
import { open } from '@op-engineering/op-sqlite';
type SQLiteDB = ReturnType<typeof open>;

import type { AztecAsyncCounter, AztecAsyncKVStore, StoreSize } from '@aztec/kv-store/interfaces';
import { OPSqliteAztecMap } from './map.js';
import { OPSqliteAztecMultiMap } from './multi_map.js';
import { OPSqliteAztecSet } from './set.js';
import { OPSqliteAztecArray } from './array.js';
import { OPSqliteAztecSingleton } from './singleton.js';

/** The key type for use with the kv-store */
type Key = string | number | Uint8Array | Array<string | number>;
type Value = NonNullable<any>;

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS data (
  container TEXT NOT NULL,
  key       TEXT NOT NULL,
  keyCount  INTEGER NOT NULL,
  slot      TEXT NOT NULL,
  value     BLOB,
  hash      TEXT NOT NULL,
  PRIMARY KEY(container, slot)
) STRICT;`;

const CREATE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS by_container_key ON data(container, key);`,
  `CREATE INDEX IF NOT EXISTS by_container_key_hash ON data(container, key, hash);`,
  `CREATE INDEX IF NOT EXISTS by_container_slot_prefix ON data(container, slot);`,
];

export type StoredRow<V extends Value = any> = {
  container: string;
  key: string;
  keyCount: number;
  slot: string;
  value: V;
  hash: string;
};

export type OpenOptions = {
  name?: string;
  performancePragmas?: boolean;
};

export class OPSqliteKVStore implements AztecAsyncKVStore {
  #db: SQLiteDB;
  #name: string;

  constructor(db: SQLiteDB, name = 'aztec_kv.sqlite') {
    this.#db = db;
    this.#name = name;
  }

  static async open({ name = 'aztec_kv.sqlite', performancePragmas = true }: OpenOptions = {}) {
    const db = open({ name });

    if (performancePragmas) {
      try {
        await db.execute('PRAGMA journal_mode=WAL;');
        await db.execute('PRAGMA synchronous=NORMAL;');
        await db.execute('PRAGMA foreign_keys=ON;');
        await db.execute('PRAGMA temp_store=MEMORY;');
      } catch (err) {
        console.log(`[OPSqliteKVStore] Pragma error (ignored):`, err);
      }
    }

    await db.execute(CREATE_TABLE);
    for (const index of CREATE_INDEXES) {
      await db.execute(index);
    }

    console.log(`[OPSqliteKVStore] Store initialization complete: ${name}`);
    return new OPSqliteKVStore(db, name);
  }

  container(name: string) {
    return new OPSqliteContainer(this.#db, name);
  }

  openMap<K extends Key, V extends Value>(name: string): OPSqliteAztecMap<K, V> {
    return new OPSqliteAztecMap<K, V>(this.#db, name);
  }

  openMultiMap<K extends Key, V extends Value>(name: string): OPSqliteAztecMultiMap<K, V> {
    return new OPSqliteAztecMultiMap<K, V>(this.#db, name);
  }

  openSet<K extends Key>(name: string): OPSqliteAztecSet<K> {
    return new OPSqliteAztecSet<K>(this.#db, name);
  }

  openArray<T extends Value>(name: string): OPSqliteAztecArray<T> {
    return new OPSqliteAztecArray<T>(this.#db, name);
  }

  openSingleton<T extends Value>(name: string): OPSqliteAztecSingleton<T> {
    return new OPSqliteAztecSingleton<T>(this.#db, name);
  }

  openCounter<K extends Key>(_name: string): AztecAsyncCounter<K> {
    throw new Error('openCounter not yet implemented for OPSqlite');
  }

  async transactionAsync<T extends Exclude<any, Promise<any>>>(callback: () => Promise<T>): Promise<T> {
    return callback();
  }

  async clear(): Promise<void> {
    await this.#db.execute('DELETE FROM data');
  }

  async delete(): Promise<void> {
    await this.#db.execute('DROP TABLE IF EXISTS data');
  }

  async estimateSize(): Promise<StoreSize> {
    const pageCount = await this.scalar<number>('PRAGMA page_count;');
    const pageSize = await this.scalar<number>('PRAGMA page_size;');
    const physicalPath = this.#db.getDbPath?.() ?? '';
    const actualSize = pageCount * pageSize;

    const { rows } = await this.#db.execute('SELECT COUNT(1) AS n FROM data;');
    const numItems = Number(rows[0]?.n ?? 0);

    return {
      mappingSize: actualSize,
      physicalFileSize: actualSize,
      actualSize,
      numItems,
      physicalPath,
    } as StoreSize & { physicalPath?: string };
  }

  async close(): Promise<void> {
    // op-sqlite does not expose an explicit close
  }

  async backupTo(_dstPath: string, _compact?: boolean): Promise<void> {
    throw new Error('backupTo not implemented in this shim');
  }

  private async scalar<T = any>(sql: string): Promise<T> {
    const { rows } = await this.#db.execute(sql);
    const key = Object.keys(rows[0] ?? {})[0];
    return rows[0]?.[key] as T;
  }
}

export class OPSqliteContainer {
  protected db: SQLiteDB;
  protected container: string;

  constructor(db: SQLiteDB, container: string) {
    this.db = db;
    this.container = container;
  }
}
