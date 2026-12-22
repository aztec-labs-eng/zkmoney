import type { Address, PublicClient, WalletClient } from 'viem';

import { EntryPointAbi, EntryPointBytecode } from '../artifacts.js';
import { deployContract } from './deploy_contract.js';

export function deployEntryPoint(walletClient: WalletClient, publicClient: PublicClient): Promise<Address> {
  return deployContract(walletClient, publicClient, EntryPointAbi, EntryPointBytecode);
}
