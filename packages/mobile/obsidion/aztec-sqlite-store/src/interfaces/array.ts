/**
 * Internalized from @aztec/kv-store/interfaces
 */
import type { Value } from './common.js';

/**
 * An array backed by a persistent store. Can not have any holes in it.
 */
interface BaseAztecArray<T extends Value> {
  push(...vals: T[]): Promise<number>;
  pop(): Promise<T | undefined>;
  setAt(index: number, val: T): Promise<boolean>;
}

export interface AztecAsyncArray<T extends Value> extends BaseAztecArray<T> {
  lengthAsync(): Promise<number>;
  atAsync(index: number): Promise<T | undefined>;
  entriesAsync(): AsyncIterableIterator<[number, T]>;
  valuesAsync(): AsyncIterableIterator<T>;
  [Symbol.asyncIterator](): AsyncIterableIterator<T>;
}

export interface AztecArray<T extends Value> extends BaseAztecArray<T> {
  length: number;
  at(index: number): T | undefined;
  entries(): IterableIterator<[number, T]>;
  values(): IterableIterator<T>;
  [Symbol.iterator](): IterableIterator<T>;
}
