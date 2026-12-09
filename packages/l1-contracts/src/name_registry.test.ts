import { describe, expect, it, vi } from 'vitest';
import type { PublicClient, WalletClient } from 'viem';

import { updateDomainOwner } from './name_registry.js';

const REGISTRY = '0x468424dae502355ea0b7555b009562e51703ddc4';
const NEW_OWNER = '0x768001056e4d89fd45bf74df3d91809f9beb1ee1';

function fakeClients(status: 'success' | 'reverted') {
  const writeContract = vi.fn((_request: unknown) => Promise.resolve('0xhash'));
  const waitForTransactionReceipt = vi.fn((_request: unknown) => Promise.resolve({ status, blockNumber: 7n }));
  return {
    wallet: { writeContract } as unknown as WalletClient,
    publicClient: { waitForTransactionReceipt } as unknown as PublicClient,
  };
}

describe('updateDomainOwner', () => {
  it('throws when the tx reverted', async () => {
    const { wallet, publicClient } = fakeClients('reverted');
    await expect(updateDomainOwner(wallet, publicClient, REGISTRY, NEW_OWNER)).rejects.toThrow(/reverted in block 7/);
  });
});
