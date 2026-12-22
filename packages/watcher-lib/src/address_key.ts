import type { EthAddress } from '@aztec-labs/foundation/eth-address';

export function addressKey(address: EthAddress | string): string {
  return (typeof address === 'string' ? address : address.toString()).toLowerCase();
}
