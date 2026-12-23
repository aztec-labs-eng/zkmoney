// Wallet helpers for the migration feature, whose `MigrationExecutor` moves funds from an old portal to a new one.
// Bindings-free: a wallet can import this module without the Noir contract bindings.
import { type Address, type Hex, type PublicClient, parseAbiItem } from 'viem';

/** The flows of `IExecutor.Flow`, in the order of the Solidity enum. */
export const MigrationFlow = {
  Withdrawal: 0,
  FrozenNotesRefund: 1,
  FrozenDepositsRefund: 2,
  UnprocessedDepositRefund: 3,
} as const;
export type MigrationFlow = (typeof MigrationFlow)[keyof typeof MigrationFlow];

const MIGRATION_PROJECT = 'migration';

const MIGRATED = parseAbiItem(
  'event Migrated(uint8 flow, bytes32 indexed recipientCommitment, uint256 migrated, address tipRecipient, uint256 relayerTip)',
);

/** One feature of a deployment entry in the manifest (`deployments[i].features[<id>]`). */
export interface DeploymentFeature {
  project: string;
  bridges: Record<string, string>;
  contracts: Record<string, string>;
  variables?: Record<string, string | number | boolean>;
}

/** The migration feature that serves one old portal. */
export interface MigrationFeature {
  /** The feature id, the key in `features`. */
  id: string;
  /** The `MigrationExecutor`. The withdrawal or refund of the old portal names it as executor. */
  executor: Address;
  /** The bridge id of the new portal (role `destination`). */
  destinationBridge: string;
}

/**
 * Find the migration feature of the old portal `sourcePortal` in the `features` of a deployment entry: the feature with
 * project `migration` and `variables.sourcePortal` equal to `sourcePortal`. The address compare ignores case. Returns
 * `undefined` when no feature matches. Throws when more than one feature matches, or when the matching feature does
 * not name its executor and its destination bridge.
 */
export function findMigrationFeature(
  features: Record<string, DeploymentFeature> | undefined,
  sourcePortal: Address,
): MigrationFeature | undefined {
  const matches = Object.entries(features ?? {}).filter(([, feature]) => {
    const source = feature.project === MIGRATION_PROJECT ? feature.variables?.sourcePortal : undefined;
    return typeof source === 'string' && source.toLowerCase() === sourcePortal.toLowerCase();
  });
  if (matches.length === 0) {
    return undefined;
  }
  if (matches.length > 1) {
    throw new Error(
      `More than one migration feature serves the portal ${sourcePortal}: ${matches.map(([id]) => id).join(', ')}.`,
    );
  }
  const [id, feature] = matches[0]!;
  const executor = feature.contracts.migrationExecutor;
  const destinationBridge = feature.bridges.destination;
  if (!executor || !destinationBridge) {
    throw new Error(`Migration feature ${id} must have contracts.migrationExecutor and bridges.destination.`);
  }
  return { id, executor: executor as Address, destinationBridge };
}

/** One `Migrated` event of a `MigrationExecutor`. */
export interface MigrationExecution {
  txHash: Hex;
  blockNumber: bigint;
  flow: MigrationFlow;
  /** The amount that the executor deposited into the new portal. */
  migrated: bigint;
  relayerTip: bigint;
}

/**
 * The migration that deposited under `recipientCommitment`, from the `Migrated` events of `executor`. `toBlock`
 * defaults to the latest block. Returns the first match, or `undefined` when there is none.
 */
export async function findMigrationExecution(
  publicClient: Pick<PublicClient, 'getLogs'>,
  executor: Address,
  recipientCommitment: Hex,
  fromBlock: bigint,
  toBlock?: bigint,
): Promise<MigrationExecution | undefined> {
  const [log] = await publicClient.getLogs({
    address: executor,
    event: MIGRATED,
    args: { recipientCommitment },
    fromBlock,
    toBlock,
  });
  if (!log || log.transactionHash === null || log.blockNumber === null) {
    return undefined;
  }
  return {
    txHash: log.transactionHash,
    blockNumber: log.blockNumber,
    flow: Number(log.args.flow) as MigrationFlow,
    migrated: log.args.migrated!,
    relayerTip: log.args.relayerTip!,
  };
}
