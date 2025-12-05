/**
 * SQLite Singleton implementation using OP-SQLite for React Native
 */
import { open } from '@op-engineering/op-sqlite';
type SQLiteDB = ReturnType<typeof open>;
import { hash } from 'ohash';
import { Encoder } from 'msgpackr';

import type { AztecAsyncSingleton } from './interfaces/singleton.js';
import type { Value } from './interfaces/common.js';
import { ensureBuffers } from './utils.js';

const SHARED_ENCODER = new Encoder();

export class OPSqliteAztecSingleton<T extends Value> implements AztecAsyncSingleton<T> {
  #db: SQLiteDB;
  #container: string;
  #slot: string;

  constructor(db: SQLiteDB, name: string) {
    this.#db = db;
    this.#container = name;
    this.#slot = `singleton:${name}`;
  }

  async getAsync(): Promise<T | undefined> {
    const { rows } = await this.#db.execute('SELECT value FROM data WHERE container=? AND slot=?', [
      this.#container,
      this.#slot,
    ]);
    const v = rows[0]?.value;
    if (!v) return undefined;
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : (v as unknown as Uint8Array);
    const unpacked = SHARED_ENCODER.unpack(bytes);
    return ensureBuffers(unpacked);
  }

  async set(val: T): Promise<boolean> {
    const packed = SHARED_ENCODER.pack(val);
    const buffer = Buffer.from(packed);
    const hashValue = packed.length < 4096 ? hash(val) : 'large';
    await this.#db.execute('INSERT OR REPLACE INTO data(container,key,keyCount,slot,value,hash) VALUES(?,?,?,?,?,?)', [
      this.#container,
      this.#slot,
      1,
      this.#slot,
      buffer,
      hashValue,
    ]);
    return true;
  }

  async delete(): Promise<boolean> {
    await this.#db.execute('DELETE FROM data WHERE container=? AND slot=?', [this.#container, this.#slot]);
    return true;
  }
}
