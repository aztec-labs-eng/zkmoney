/**
 * Configuration types for the SQLite store
 */
import type { EthAddress } from '@aztec/foundation/eth-address';

export type DataStoreConfig = {
  dataDirectory: string | undefined;
  dataStoreMapSizeKB?: number;
  l1Contracts?: { rollupAddress: EthAddress };
};
