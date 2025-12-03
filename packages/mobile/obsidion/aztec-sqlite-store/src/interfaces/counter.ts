/**
 * Internalized from @aztec/kv-store/interfaces
 */
import type { Key, Range } from './common.js';

interface AztecBaseCounter<K extends Key = Key> {
  set(key: K, value: number): Promise<void>;
  update(key: K, delta: number): Promise<void>;
}

export interface AztecCounter<K extends Key = Key> extends AztecBaseCounter<K> {
  get(key: K): number;
  keys(range: Range<K>): IterableIterator<K>;
  entries(range: Range<K>): IterableIterator<[K, number]>;
}

export interface AztecAsyncCounter<K extends Key = Key> extends AztecBaseCounter<K> {
  getAsync(key: K): Promise<number>;
  keysAsync(range: Range<K>): AsyncIterableIterator<K>;
  entriesAsync(range: Range<K>): AsyncIterableIterator<[K, number]>;
}
