import type { Address, PublicClient, WalletClient } from 'viem';

import { MockLegacyDepositPoolAbi, MockLegacyDepositPoolBytecode } from '../artifacts.js';
import { deployContract } from './deploy_contract.js';

export function deployMockLegacyDepositPool(
  walletClient: WalletClient,
  publicClient: PublicClient,
  rollupVersion: bigint,
): Promise<Address> {
  return deployContract(walletClient, publicClient, MockLegacyDepositPoolAbi, MockLegacyDepositPoolBytecode, [
    rollupVersion,
  ]);
}
