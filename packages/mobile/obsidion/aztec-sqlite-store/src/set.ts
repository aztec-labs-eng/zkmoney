/**
 * SQLite Set implementation using OP-SQLite for React Native
 */
import { open } from '@op-engineering/op-sqlite';
type SQLiteDB = ReturnType<typeof open>;

import type { AztecAsyncSet, Range } from '@aztec/kv-store/interfaces';
import { OPSqliteAztecMap } from './map.js';

/** The key type for use with the kv-store */
type Key = string | number | Uint8Array | Array<string | number>;

export class OPSqliteAztecSet<K extends Key> implements AztecAsyncSet<K> {
  #map: OPSqliteAztecMap<K, boolean>;

  constructor(db: SQLiteDB, mapName: string) {
    this.#map = new OPSqliteAztecMap<K, boolean>(db, mapName);
  }

  async *entriesAsync(range: Range<K> = {}): AsyncIterableIterator<K> {
    for await (const k of this.#map.keysAsync(range)) yield k;
  }

  async add(key: K): Promise<void> {
    return this.#map.set(key, true);
  }

  async delete(key: K): Promise<void> {
    return this.#map.delete(key);
  }

  async hasAsync(key: K): Promise<boolean> {
    return this.#map.hasAsync(key);
  }

  async clear(): Promise<void> {
    return this.#map.clear();
  }
}
