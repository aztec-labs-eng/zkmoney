/**
 * Internalized from @aztec/kv-store/interfaces
 */
import type { AztecAsyncKVStore, AztecKVStore } from './store.js';

export function isSyncStore(store: AztecKVStore | AztecAsyncKVStore): store is AztecKVStore {
  return (store as AztecKVStore).syncGetters === true;
}
