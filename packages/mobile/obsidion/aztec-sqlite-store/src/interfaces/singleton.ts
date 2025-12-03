/**
 * Internalized from @aztec/kv-store/interfaces
 */

interface AztecBaseSingleton<T> {
  set(val: T): Promise<boolean>;
  delete(): Promise<boolean>;
}

export interface AztecSingleton<T> extends AztecBaseSingleton<T> {
  get(): T | undefined;
}

export interface AztecAsyncSingleton<T> extends AztecBaseSingleton<T> {
  getAsync(): Promise<T | undefined>;
}
