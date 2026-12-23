import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { getFeeJuiceBalance } from '@aztec-labs/aztec.js/utils';
import { deriveStorageSlotInMap } from '@aztec-labs/stdlib/hash';

import { RelayVaultAbi } from '@aztec-relay/l1-contracts';
import { FeePoolAbi } from '@obsidion/l1-contracts/abis/FeePool.js';

import { type Address, type Hex, type PublicClient, isAddressEqual } from 'viem';

import type { ObserverNode } from './aztec_node.js';
import { feeAssetAmount } from './fee_asset.js';
import { RELAY_LEDGER_BALANCES_SLOT } from './relay_ledger.js';

/** The spenders of the FeePool that fund a ClaimFPC: one pays its fee juice, the other its relay balance. */
const FEE_POOL_FUNDERS = ['fee_juice', 'relay'] as const;

export type FeePoolFunder = (typeof FEE_POOL_FUNDERS)[number];

export interface FunderAllowance {
  funder: FeePoolFunder;
  /** What the funder can pull from the FeePool now, in fee asset. */
  available: number;
  /** The seconds until the FeePool can stop serving the funder. Zero for a funder that the pool does not list. */
  timeLeftSeconds: number;
}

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
  feePoolBalance: number;
  funders: FunderAllowance[];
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
  feePool: Address;
  funders: Record<FeePoolFunder, Address>;
  blockNumber: bigint;
  nowSeconds: number;
}): Promise<L1Funding> {
  const { client, funders, blockNumber } = args;
  const pool = { address: args.feePool, abi: FeePoolAbi, blockNumber } as const;
  const [remainder, balance, spenders, available] = await Promise.all([
    client.readContract({
      address: args.vault,
      abi: RelayVaultAbi,
      functionName: 'remainders',
      args: [args.app as Hex],
      blockNumber,
    }),
    client.readContract({ ...pool, functionName: 'balance' }),
    client.readContract({ ...pool, functionName: 'spenders' }),
    Promise.all(
      FEE_POOL_FUNDERS.map(funder =>
        client.readContract({ ...pool, functionName: 'available', args: [funders[funder]] }),
      ),
    ),
  ]);
  return {
    vaultRemainder: feeAssetAmount(remainder),
    feePoolBalance: feeAssetAmount(balance),
    funders: FEE_POOL_FUNDERS.map((funder, index) => {
      const listed = spenders.find(spender => isAddressEqual(spender.config.spender, funders[funder]));
      return {
        funder,
        available: feeAssetAmount(available[index]),
        timeLeftSeconds: listed === undefined ? 0 : Math.max(Number(servedUntil(listed)) - args.nowSeconds, 0),
      };
    }),
  };
}

/** The pool serves a spender until `activeUntil`, and anyone can release a spender that has not pulled for `idleTimeout`. */
function servedUntil(spender: { config: { activeUntil: bigint; idleTimeout: bigint }; lastPulledAt: bigint }): bigint {
  const idleAt = spender.lastPulledAt + spender.config.idleTimeout;
  return idleAt < spender.config.activeUntil ? idleAt : spender.config.activeUntil;
}
