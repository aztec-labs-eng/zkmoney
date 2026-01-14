/**
 * Store utility functions
 */
import type { EthAddress } from '@aztec/foundation/eth-address';
import type { Logger } from '@aztec/foundation/log';
import type { AztecAsyncSingleton, AztecSingleton, AztecAsyncKVStore, AztecKVStore } from '@aztec/kv-store/interfaces';

/** Check if store supports sync getters */
function isSyncStore(store: AztecKVStore | AztecAsyncKVStore): store is AztecAsyncKVStore {
  return (store as AztecKVStore).syncGetters === true;
}

/**
 * Clears the store if the rollup address does not match the one stored in the database.
 */
export async function initStoreForRollup<T extends AztecKVStore | AztecAsyncKVStore>(
  store: T,
  rollupAddress: EthAddress,
  log?: Logger,
): Promise<T> {
  if (!rollupAddress) {
    throw new Error('Rollup address is required');
  }

  const rollupAddressValue = store.openSingleton<ReturnType<EthAddress['toString']>>('rollupAddress');
  const rollupAddressString = rollupAddress.toString();

  const storedRollupAddressString = isSyncStore(store)
    ? (rollupAddressValue as AztecSingleton<ReturnType<EthAddress['toString']>>).get()
    : await (rollupAddressValue as AztecAsyncSingleton<ReturnType<EthAddress['toString']>>).getAsync();

  if (typeof storedRollupAddressString !== 'undefined' && storedRollupAddressString !== rollupAddressString) {
    log?.warn(`Rollup address mismatch. Clearing entire database...`, {
      expected: rollupAddressString,
      found: storedRollupAddressString,
    });
    await store.clear();
  }

  await rollupAddressValue.set(rollupAddressString);
  return store;
}
