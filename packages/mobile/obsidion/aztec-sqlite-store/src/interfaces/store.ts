/**
 * Internalized from @aztec/kv-store/interfaces
 */
import type { AztecArray, AztecAsyncArray } from './array.js';
import type { Key, StoreSize, Value } from './common.js';
import type { AztecAsyncCounter, AztecCounter } from './counter.js';
import type { AztecAsyncMap, AztecMap } from './map.js';
import type { AztecAsyncMultiMap, AztecMultiMap } from './multi_map.js';
import type { AztecAsyncSet, AztecSet } from './set.js';
import type { AztecAsyncSingleton, AztecSingleton } from './singleton.js';

/** A key-value store */
export interface AztecKVStore {
  syncGetters: true;
  openMap<K extends Key, V extends Value>(name: string): AztecMap<K, V>;
  openSet<K extends Key>(name: string): AztecSet<K>;
  openMultiMap<K extends Key, V extends Value>(name: string): AztecMultiMap<K, V>;
  openArray<T extends Value>(name: string): AztecArray<T>;
  openSingleton<T extends Value>(name: string): AztecSingleton<T>;
  openCounter<K extends Key>(name: string): AztecCounter<K>;
  transaction<T extends Exclude<any, Promise<any>>>(callback: () => T): Promise<T>;
  clear(): Promise<void>;
  delete(): Promise<void>;
  estimateSize(): Promise<StoreSize>;
  close(): Promise<void>;
}

export interface AztecAsyncKVStore {
  openMap<K extends Key, V extends Value>(name: string): AztecAsyncMap<K, V>;
  openSet<K extends Key>(name: string): AztecAsyncSet<K>;
  openMultiMap<K extends Key, V extends Value>(name: string): AztecAsyncMultiMap<K, V>;
  openArray<T extends Value>(name: string): AztecAsyncArray<T>;
  openSingleton<T extends Value>(name: string): AztecAsyncSingleton<T>;
  openCounter<K extends Key>(name: string): AztecAsyncCounter<K>;
  transactionAsync<T extends Exclude<any, Promise<any>>>(callback: () => Promise<T>): Promise<T>;
  clear(): Promise<void>;
  delete(): Promise<void>;
  estimateSize(): Promise<StoreSize>;
  close(): Promise<void>;
  backupTo(dstPath: string, compact?: boolean): Promise<void>;
}
