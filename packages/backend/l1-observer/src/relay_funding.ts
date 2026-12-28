import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { getFeeJuiceBalance } from '@aztec-labs/aztec.js/utils';
import { deriveStorageSlotInMap } from '@aztec-labs/stdlib/hash';

import { RelayVaultAbi } from '@aztec-relay/l1-contracts';

import { type Address, type Hex, type PublicClient, erc20Abi } from 'viem';

import type { ObserverNode } from './aztec_node.js';
import { feeAssetAmount } from './fee_asset.js';
import { RELAY_LEDGER_BALANCES_SLOT } from './relay_ledger.js';

/** The balances of a ClaimFPC on L2, in fee asset. */
export interface ClaimFpcBalances {
  /** What the relay ledger holds to pay for the ClaimFPC's requests. */
  relay: number;
  feeJuice: number;
}

/** What funds a ClaimFPC from L1, in fee asset. */
export interface L1Funding {
  /** What the vault holds for the ClaimFPC from settled requests, until a push returns it to the relay balance. */
  vaultRemainder: number;
  /** What the FeeSplitter holds until someone calls `split`. */
  feeSplitterBalance: number;
}

export async function readClaimFpcBalances(
  node: ObserverNode,
  fpc: { app: string; ledger: string },
): Promise<ClaimFpcBalances> {
  const app = AztecAddress.fromStringUnsafe(fpc.app);
  const slot = await deriveStorageSlotInMap(new Fr(RELAY_LEDGER_BALANCES_SLOT), app);
  const [relay, feeJuice] = await Promise.all([
    node.getPublicStorageAt('latest', AztecAddress.fromStringUnsafe(fpc.ledger), slot),
    getFeeJuiceBalance(app, node),
  ]);
  return { relay: feeAssetAmount(relay.toBigInt()), feeJuice: feeAssetAmount(feeJuice) };
}

export async function readL1Funding(args: {
  client: PublicClient;
  app: string;
  vault: Address;
  feeSplitter: Address;
  feeAsset: Address;
  blockNumber: bigint;
}): Promise<L1Funding> {
  const { client, blockNumber } = args;
  const [remainder, balance] = await Promise.all([
    client.readContract({
      address: args.vault,
      abi: RelayVaultAbi,
      functionName: 'remainders',
      args: [args.app as Hex],
      blockNumber,
    }),
    client.readContract({
      address: args.feeAsset,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [args.feeSplitter],
      blockNumber,
    }),
  ]);
  return { vaultRemainder: feeAssetAmount(remainder), feeSplitterBalance: feeAssetAmount(balance) };
}
