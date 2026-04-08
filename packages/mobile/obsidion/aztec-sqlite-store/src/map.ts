/**
 * SQLite Map implementation using OP-SQLite for React Native
 */
import { open } from '@op-engineering/op-sqlite';
type SQLiteDB = ReturnType<typeof open>;
import { hash } from 'ohash';
import { Encoder } from 'msgpackr';

import type { AztecAsyncMap, Range } from '@aztec/kv-store/interfaces';
import { ensureBuffers } from './utils.js';

/** The key type for use with the kv-store */
type Key = string | number | Uint8Array | Array<string | number>;
type Value = NonNullable<any>;

// Shared encoder instance for all maps to reduce memory overhead
const SHARED_ENCODER = new Encoder();

export class OPSqliteAztecMap<K extends Key, V extends Value> implements AztecAsyncMap<K, V> {
  protected db: SQLiteDB;
  protected container: string;
  protected name: string;

  constructor(db: SQLiteDB, mapName: string) {
    this.db = db;
    this.container = `map:${mapName}`;
    this.name = mapName;
  }

  async getAsync(key: K): Promise<V | undefined> {
    const slot = this.slot(key, 0);
    const { rows } = await this.db.execute('SELECT value FROM data WHERE container=? AND slot=?', [
      this.container,
      slot,
    ]);
    const v = rows?.[0]?.value;
    if (!v) {
      if (this.isTipsRelated()) {
        console.log(`[KV_TIPS] getAsync(${this.container}, key=${String(key)}) → undefined (no row)`);
      }
      return undefined;
    }
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : (v as unknown as Uint8Array);
    const unpacked = SHARED_ENCODER.unpack(bytes);
    const result = ensureBuffers(unpacked);
    if (this.isTipsRelated()) {
      console.log(`[KV_TIPS] getAsync(${this.container}, key=${String(key)}) → ${JSON.stringify(result)?.substring(0, 80)}`);
    }
    return result;
  }

  async hasAsync(key: K): Promise<boolean> {
    const slot = this.slot(key, 0);
    const { rows } = await this.db.execute('SELECT EXISTS(SELECT 1 FROM data WHERE container=? AND slot=?) AS e', [
      this.container,
      slot,
    ]);
    return rows[0]?.e === 1;
  }

  async sizeAsync(): Promise<number> {
    const { rows } = await this.db.execute('SELECT COUNT(1) AS n FROM data WHERE container=? AND slot GLOB ?', [
      this.container,
      `map:${this.name}:slot:*`,
    ]);
    return Number(rows?.[0]?.n ?? 0);
  }

  async set(key: K, val: V): Promise<void> {
    const norm = this.normalizeKey(key);
    const slot = this.slot(key, 0);
    const packed = SHARED_ENCODER.pack(val);
    const buffer = Buffer.from(packed);
    const hashValue = packed.length < 4096 ? hash(val) : 'large';
    if (this.isTipsRelated()) {
      console.log(`[KV_TIPS] set(${this.container}, key=${String(key)}, val=${JSON.stringify(val)?.substring(0, 80)})`);
    }
    await this.db.execute('INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)', [
      this.container,
      norm,
      1,
      slot,
      buffer,
      hashValue,
    ]);
  }

  async setMany(entries: { key: K; value: V }[]): Promise<void> {
    if (entries.length === 0) return;
    const batchParams = entries.map(({ key, value }) => {
      const norm = this.normalizeKey(key);
      const slot = this.slot(key, 0);
      const packed = SHARED_ENCODER.pack(value);
      const buffer = Buffer.from(packed);
      const hashValue = packed.length < 4096 ? hash(value) : 'large';
      return [this.container, norm, 1, slot, buffer, hashValue];
    });
    await this.db.execute(
      'INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)',
      batchParams,
    );
  }

  async setIfNotExists(key: K, val: V): Promise<boolean> {
    const norm = this.normalizeKey(key);
    const slot = this.slot(key, 0);
    const packed = SHARED_ENCODER.pack(val);
    const buffer = Buffer.from(packed);
    const hashValue = packed.length < 4096 ? hash(val) : 'large';
    const result = await this.db.execute(
      'INSERT OR IGNORE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)',
      [this.container, norm, 1, slot, buffer, hashValue],
    );
    return (result.rowsAffected ?? 0) > 0;
  }

  async delete(key: K): Promise<void> {
    if (this.isTipsRelated()) {
      console.log(`[KV_TIPS] delete(${this.container}, key=${String(key)})`);
    }
    const prefix = `map:${this.name}:slot:${this.normalizeKey(key)}:`;
    await this.db.execute('DELETE FROM data WHERE container=? AND slot GLOB ?', [this.container, `${prefix}*`]);
  }

  async clear(): Promise<void> {
    const prefix = `map:${this.name}:slot:`;
    await this.db.execute('DELETE FROM data WHERE container=? AND slot GLOB ?', [this.container, `${prefix}*`]);
  }

  async *entriesAsync(range: Range<K> = {}): AsyncIterableIterator<[K, V]> {
    const bounds = this.buildBounds(range);
    const order = range.reverse ? 'DESC' : 'ASC';
    const limitSql = range.limit ? `LIMIT ${Number(range.limit)}` : '';
    const { rows } = await this.db.execute(
      `SELECT key, value FROM data WHERE container=? AND slot GLOB ? ${bounds.where} ORDER BY key ${order} ${limitSql}`,
      [this.container, `map:${this.name}:slot:*`, ...bounds.params],
    );
    for (const r of rows as any[]) {
      const k = this.denormalizeKey(String(r.key));
      const bytes = r.value instanceof ArrayBuffer ? new Uint8Array(r.value) : (r.value as unknown as Uint8Array);
      const unpacked = SHARED_ENCODER.unpack(bytes);
      yield [k as K, ensureBuffers(unpacked) as V];
    }
  }

  async *valuesAsync(range: Range<K> = {}): AsyncIterableIterator<V> {
    const bounds = this.buildBounds(range);
    const order = range.reverse ? 'DESC' : 'ASC';
    const limitSql = range.limit ? `LIMIT ${Number(range.limit)}` : '';
    const { rows } = await this.db.execute(
      `SELECT value FROM data WHERE container=? AND slot GLOB ? ${bounds.where} ORDER BY key ${order} ${limitSql}`,
      [this.container, `map:${this.name}:slot:*`, ...bounds.params],
    );
    for (const r of rows as any[]) {
      const bytes = r.value instanceof ArrayBuffer ? new Uint8Array(r.value) : (r.value as unknown as Uint8Array);
      const unpacked = SHARED_ENCODER.unpack(bytes);
      yield ensureBuffers(unpacked) as V;
    }
  }

  async *keysAsync(range: Range<K> = {}): AsyncIterableIterator<K> {
    const bounds = this.buildBounds(range);
    const order = range.reverse ? 'DESC' : 'ASC';
    const limitSql = range.limit ? `LIMIT ${Number(range.limit)}` : '';
    const { rows } = await this.db.execute(
      `SELECT key FROM data WHERE container=? AND slot GLOB ? ${bounds.where} ORDER BY key ${order} ${limitSql}`,
      [this.container, `map:${this.name}:slot:*`, ...bounds.params],
    );
    for (const r of rows as any[]) {
      yield this.denormalizeKey(String(r.key)) as K;
    }
  }

  private buildBounds(range: Range<K>): { where: string; params: any[] } {
    const clauses: string[] = [];
    const params: any[] = [];
    if (range.start !== undefined) {
      clauses.push(range.reverse ? 'AND key <= ?' : 'AND key >= ?');
      params.push(this.normalizeKey(range.start as K));
    }
    if (range.end !== undefined) {
      clauses.push(range.reverse ? 'AND key > ?' : 'AND key < ?');
      params.push(this.normalizeKey(range.end as K));
    }
    return { where: clauses.join(' '), params };
  }

  protected normalizeKey(key: K): string {
    const arr = (Array.isArray(key) ? key : [key]) as any[];
    // Zero-pad numbers to 12 digits so SQLite string comparisons preserve numeric ordering.
    // Without padding, "n_21" < "n_5" lexicographically, which breaks range queries like
    // deleteBlockHashesBefore() that rely on key < ? comparisons.
    return arr.map(el => (typeof el === 'number' ? `n_${String(el).padStart(12, '0')}` : String(el))).join(',');
  }

  protected denormalizeKey(key: string): K {
    const parts = key.split(',').map(p => (p.startsWith('n_') ? Number(p.slice(2)) : p));
    return (parts.length > 1 ? parts : parts[0]) as any;
  }

  protected slot(key: K, index: number = 0): string {
    return `map:${this.name}:slot:${this.normalizeKey(key)}:${index}`;
  }

  protected isTipsRelated(): boolean {
    return this.name.includes('l2_tips') || this.name.includes('l2_block_hashes');
  }
}
