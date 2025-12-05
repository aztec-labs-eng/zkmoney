/**
 * Internalized from @aztec/kv-store/interfaces
 */
import type { Key, Range } from './common.js';

interface AztecBaseSet<K extends Key> {
  add(key: K): Promise<void>;
  delete(key: K): Promise<void>;
}

export interface AztecSet<K extends Key> extends AztecBaseSet<K> {
  has(key: K): boolean;
  entries(range?: Range<K>): IterableIterator<K>;
}

export interface AztecAsyncSet<K extends Key> extends AztecBaseSet<K> {
  hasAsync(key: K): Promise<boolean>;
  entriesAsync(range?: Range<K>): AsyncIterableIterator<K>;
}
