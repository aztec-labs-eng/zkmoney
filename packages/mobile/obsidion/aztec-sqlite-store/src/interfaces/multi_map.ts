/**
 * Internalized from @aztec/kv-store/interfaces
 */
import type { Key, Value } from './common.js';
import type { AztecAsyncMap, AztecMap } from './map.js';

export interface AztecMultiMap<K extends Key, V extends Value> extends AztecMap<K, V> {
  getValues(key: K): IterableIterator<V>;
  deleteValue(key: K, val: V): Promise<void>;
}

export interface AztecAsyncMultiMap<K extends Key, V extends Value> extends AztecAsyncMap<K, V> {
  getValuesAsync(key: K): AsyncIterableIterator<V>;
  deleteValue(key: K, val: V): Promise<void>;
}
