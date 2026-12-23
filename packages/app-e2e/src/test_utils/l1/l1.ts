// zk.money's half of oxide's L1 helpers. Oxide's half (`getL1RpcUrl`) stays in `@oxide/end-to-end`.
import { getPrivateKeyFromIndex } from '@oxide/end-to-end/dest/src/aztec_e2e/fixtures/setup.js';
import { deployL1Contract } from '@aztec-labs/ethereum/deploy-l1-contract';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';

import type { Address, Hex } from 'viem';
import { expect } from 'vitest';

export function getL1PrivateKey(index: number): Hex {
  const privateKey = getPrivateKeyFromIndex(index);
  if (!privateKey) {
    throw new Error(`Could not derive Anvil private key at index ${index}`);
  }
  return `0x${privateKey.toString('hex')}` as Hex;
}

export async function deploy(
  l1Client: ExtendedViemWalletClient,
  abi: readonly unknown[],
  bytecode: Hex,
  args: readonly unknown[] = [],
): Promise<Address> {
  const { address } = await deployL1Contract(l1Client, abi, bytecode, args);
  return address.toString() as Address;
}

export async function waitForL1(l1Client: ExtendedViemWalletClient, hash: Hex): Promise<void> {
  const receipt = await l1Client.waitForTransactionReceipt({ hash });
  expect(receipt.status).toBe('success');
}

export async function expectContractCode(l1Client: ExtendedViemWalletClient, address: Address): Promise<void> {
  const code = await l1Client.getCode({ address });
  expect(code).toBeDefined();
  expect(code).not.toBe('0x');
}

export async function expectNoContractCode(l1Client: ExtendedViemWalletClient, address: Address): Promise<void> {
  const code = await l1Client.getCode({ address });
  expect(code === undefined || code === '0x').toBe(true);
}
