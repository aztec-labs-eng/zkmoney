import { type L1ChainOptions, startL1Sim } from '@obsidion/l1-sim';
import { type PublicClient, type WalletClient, createPublicClient, createWalletClient, http } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

export const L1_POLLING_INTERVAL_MS = 250;

export interface L1Chain {
  rpcUrl: string;
  publicClient: PublicClient;
  chainId: bigint;
  walletFor(account: PrivateKeyAccount): WalletClient;
  stop(): Promise<void>;
}

export async function startL1Chain(opts: Pick<L1ChainOptions, 'hardfork'> = {}): Promise<L1Chain> {
  const { rpcUrl, stop } = await startL1Sim(opts);
  const publicClient = createPublicClient({
    chain: foundry,
    transport: http(rpcUrl),
    ccipRead: false,
    pollingInterval: L1_POLLING_INTERVAL_MS,
  });
  let chainId: bigint;
  try {
    chainId = BigInt(await publicClient.getChainId());
  } catch (err) {
    await stop();
    throw err;
  }
  return {
    rpcUrl,
    publicClient,
    chainId,
    walletFor: account =>
      createWalletClient({ account, chain: foundry, transport: http(rpcUrl), pollingInterval: L1_POLLING_INTERVAL_MS }),
    stop,
  };
}
