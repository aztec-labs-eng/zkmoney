/**
 * Internalized from @aztec/kv-store/interfaces
 */
import type { Key, Range, Value } from './common.js';

interface AztecBaseMap<K extends Key, V extends Value> {
  set(key: K, val: V): Promise<void>;
  setMany(entries: { key: K; value: V }[]): Promise<void>;
  setIfNotExists(key: K, val: V): Promise<boolean>;
  delete(key: K): Promise<void>;
}

export interface AztecMap<K extends Key, V extends Value> extends AztecBaseMap<K, V> {
  get(key: K): V | undefined;
  size(): number;
  has(key: K): boolean;
  entries(range?: Range<K>): IterableIterator<[K, V]>;
  values(range?: Range<K>): IterableIterator<V>;
  keys(range?: Range<K>): IterableIterator<K>;
  clear(): Promise<void>;
}

export interface AztecAsyncMap<K extends Key, V extends Value> extends AztecBaseMap<K, V> {
  getAsync(key: K): Promise<V | undefined>;
  hasAsync(key: K): Promise<boolean>;
  entriesAsync(range?: Range<K>): AsyncIterableIterator<[K, V]>;
  valuesAsync(range?: Range<K>): AsyncIterableIterator<V>;
  keysAsync(range?: Range<K>): AsyncIterableIterator<K>;
  sizeAsync(): Promise<number>;
  clear(): Promise<void>;
}
