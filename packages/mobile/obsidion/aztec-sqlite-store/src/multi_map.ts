/**
 * SQLite MultiMap implementation using OP-SQLite for React Native
 */
import { hash } from 'ohash';
import { Encoder } from 'msgpackr';

import type { AztecAsyncMultiMap } from '@aztec/kv-store/interfaces';
import { OPSqliteAztecMap } from './map.js';
import { ensureBuffers } from './utils.js';

/** The key type for use with the kv-store */
type Key = string | number | Uint8Array | Array<string | number>;
type Value = NonNullable<any>;

const SHARED_ENCODER = new Encoder();

export class OPSqliteAztecMultiMap<K extends Key, V extends Value>
  extends OPSqliteAztecMap<K, V>
  implements AztecAsyncMultiMap<K, V>
{
  override async set(key: K, val: V): Promise<void> {
    const norm = this.normalizeKey(key);
    const packed = SHARED_ENCODER.pack(val);
    const buffer = Buffer.from(packed);
    const hashValue = packed.length < 4096 ? hash(val) : 'large';
    const slot = `multimap:${this.name}:slot:${norm}:${hashValue}`;
    await this.db.execute('INSERT OR IGNORE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)', [
      this.container,
      norm,
      1,
      slot,
      buffer,
      hashValue,
    ]);
  }

  async getAll(key: K): Promise<V[]> {
    const norm = this.normalizeKey(key);
    const { rows } = await this.db.execute('SELECT value FROM data WHERE container=? AND key=? AND slot GLOB ?', [
      this.container,
      norm,
      `multimap:${this.name}:slot:${norm}:*`,
    ]);
    return (rows as any[]).map(r => {
      const bytes = r.value instanceof ArrayBuffer ? new Uint8Array(r.value) : (r.value as unknown as Uint8Array);
      const unpacked = SHARED_ENCODER.unpack(bytes);
      return ensureBuffers(unpacked);
    });
  }

  async deleteValue(key: K, val: V): Promise<void> {
    const norm = this.normalizeKey(key);
    const h = hash(val);
    await this.db.execute('DELETE FROM data WHERE container=? AND key=? AND hash=?', [this.container, norm, h]);
  }

  async *getValuesAsync(key: K): AsyncIterableIterator<V> {
    const norm = this.normalizeKey(key);
    const { rows } = await this.db.execute('SELECT value FROM data WHERE container=? AND key=? AND slot GLOB ?', [
      this.container,
      norm,
      `multimap:${this.name}:slot:${norm}:*`,
    ]);
    for (const r of rows as any[]) {
      const bytes = r.value instanceof ArrayBuffer ? new Uint8Array(r.value) : (r.value as unknown as Uint8Array);
      const unpacked = SHARED_ENCODER.unpack(bytes);
      yield ensureBuffers(unpacked);
    }
  }

  /**
   * Gets the number of values at the given key.
   * @param key - The key to get the number of values from
   * @returns The number of values at the given key
   */
  async getValueCountAsync(key: K): Promise<number> {
    const norm = this.normalizeKey(key);
    const { rows } = await this.db.execute(
      'SELECT COUNT(*) as count FROM data WHERE container=? AND key=? AND slot GLOB ?',
      [this.container, norm, `multimap:${this.name}:slot:${norm}:*`],
    );
    return Number(rows?.[0]?.count ?? 0);
  }
}
