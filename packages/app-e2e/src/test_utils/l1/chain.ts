import { type L1ChainOptions, startL1Sim } from '@obsidion/l1-sim';
import { type PublicClient, type WalletClient, createPublicClient, createWalletClient, http } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

/**
 * The receipt polling interval of the chain's clients. The chain mines each transaction at once, so viem's default of
 * 4 s only adds a wait to each receipt.
 */
export const L1_POLLING_INTERVAL_MS = 250;

/** A local L1 with no rollup, for the suites that test L1 contracts only. */
export interface L1Chain {
  rpcUrl: string;
  publicClient: PublicClient;
  chainId: bigint;
  /** A wallet client that sends from `account`. */
  walletFor(account: PrivateKeyAccount): WalletClient;
  stop(): Promise<void>;
}

/**
 * Starts zk.money's L1 sim (`@obsidion/l1-sim`) in this process, behind a JSON-RPC URL on a free port. It runs the
 * `osaka` hardfork by default, so WebAuthn assertions verify P256 signatures through the EIP-7951 precompile.
 */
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
