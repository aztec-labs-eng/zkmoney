// The direct migration path of the destination: one `MigrationExecutor` for each source portal. A refund of the frozen
// source portal that names the executor deposits into the destination portal in the same L1 transaction.
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { MockV3AggregatorAbi, MockV3AggregatorBytecode } from '@obsidion/l1-contracts/abis/MockV3Aggregator.js';
import { MigrationExecutorAbi } from '@obsidion/l1-contracts/artifacts.js';
import { deployMigrationExecutor } from '@obsidion/l1-contracts/deploy/deploy_migration_executor.js';
import { type Address, type Hash, type PublicClient, getAddress, getContract, zeroHash } from 'viem';

import { deploy } from '../l1/l1.js';
import type { RollupSetup } from '../rollup/rollup_setup.js';

/** The decimals that a `MigrationSubsidy` requires of its ETH/USD feed. */
const FEED_DECIMALS = 8;

/** The migration executor of one source portal. */
export interface DirectMigration {
  executor: Address;
}

/** One `Migrated` event of a migration executor. */
export interface Migration {
  migrated: bigint;
  relayerTip: bigint;
  tipRecipient: Address;
  txHash: Hash;
}

/**
 * Deploys a `MigrationExecutor` from `sourcePortal` to `destinationPortal`, as the destination does before the freeze.
 * A relay request pays the relayer of a refund, so the subsidy that the executor creates names no `OperationExecutor`
 * and holds nothing. Its constructor still takes a payout token and an ETH/USD feed.
 */
export async function deployDirectMigration(
  dest: RollupSetup,
  args: { sourcePortal: Address; destinationPortal: Address; payoutToken: Address },
): Promise<DirectMigration> {
  const l1Client = dest.context.deployL1ContractsValues.l1Client as ExtendedViemWalletClient;
  const priceFeed = await deploy(l1Client, MockV3AggregatorAbi, MockV3AggregatorBytecode, [
    FEED_DECIMALS,
    10n ** BigInt(FEED_DECIMALS),
  ]);
  const { executor } = await deployMigrationExecutor(l1Client, {
    sourcePortal: EthAddress.fromString(args.sourcePortal),
    destinationPortal: EthAddress.fromString(args.destinationPortal),
    payoutToken: EthAddress.fromString(args.payoutToken),
    subsidyOwner: EthAddress.fromString(l1Client.account.address),
    operationExecutorCodeHash: zeroHash,
    priceFeed: EthAddress.fromString(priceFeed),
  });
  return { executor: getAddress(executor.toString()) };
}

/** The `Migrated` events of `migration`'s executor for `recipientCommitment`. */
export async function migratedEvents(
  publicClient: PublicClient,
  migration: DirectMigration,
  recipientCommitment: `0x${string}`,
): Promise<Migration[]> {
  const events = await getContract({
    address: migration.executor,
    abi: MigrationExecutorAbi,
    client: publicClient,
  }).getEvents.Migrated({ recipientCommitment }, { fromBlock: 0n });
  return events.map(({ args, transactionHash }) => ({
    migrated: args.migrated!,
    relayerTip: args.relayerTip!,
    tipRecipient: getAddress(args.tipRecipient!),
    txHash: transactionHash,
  }));
}
