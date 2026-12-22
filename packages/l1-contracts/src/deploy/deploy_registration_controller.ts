import type { Address, PublicClient, WalletClient } from 'viem';

import { RegistrationControllerAbi, RegistrationControllerBytecode } from '../artifacts.js';
import { deployContract } from './deploy_contract.js';

export function deployRegistrationController(
  walletClient: WalletClient,
  publicClient: PublicClient,
  nameRegistry: Address,
  feeToken: Address,
  registrationMin: bigint,
  registrationFee: bigint,
): Promise<Address> {
  return deployContract(walletClient, publicClient, RegistrationControllerAbi, RegistrationControllerBytecode, [
    nameRegistry,
    feeToken,
    registrationMin,
    registrationFee,
  ]);
}
