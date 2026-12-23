import { describe, expect, it, vi } from 'vitest';
import { type Address, type Hex, type PublicClient, getAddress } from 'viem';

import { type DeploymentFeature, MigrationFlow, findMigrationExecution, findMigrationFeature } from './migration.js';

const SOURCE_PORTAL = '0x1111111111111111111111111111111111111111' as Address;
const EXECUTOR = '0x3333333333333333333333333333333333333333' as Address;
const SUBSIDY = '0x4444444444444444444444444444444444444444' as Address;
const DAI = '0x5555555555555555555555555555555555555555' as Address;
const OTHER_PORTAL = '0x7777777777777777777777777777777777777777' as Address;
const CODE_HASH = `0x${'ab'.repeat(32)}` as Hex;
const COMMITMENT = `0x${'01'.repeat(32)}` as Hex;
const TX_HASH = `0x${'cd'.repeat(32)}` as Hex;

function migrationFeature(sourcePortal: string, executor = EXECUTOR): DeploymentFeature {
  return {
    project: 'migration',
    bridges: { destination: 'brg-susds-v6' },
    contracts: { migrationExecutor: executor, migrationExecutorSubsidy: SUBSIDY },
    variables: { sourcePortal, payoutToken: DAI, operationExecutorCodeHash: CODE_HASH },
  };
}

describe('findMigrationFeature', () => {
  it('returns undefined when no feature serves the portal', () => {
    expect(findMigrationFeature(undefined, SOURCE_PORTAL)).toBeUndefined();
    expect(
      findMigrationFeature(
        {
          'fea-mig-other': migrationFeature(OTHER_PORTAL),
          'fea-sky': { ...migrationFeature(SOURCE_PORTAL), project: 'sky' },
        },
        SOURCE_PORTAL,
      ),
    ).toBeUndefined();
  });

  it('finds the one feature that serves the portal, ignoring the address case', () => {
    const features = {
      'fea-mig-other': migrationFeature(OTHER_PORTAL),
      'fea-mig-susds-v6': migrationFeature(getAddress(SOURCE_PORTAL).toUpperCase().replace('0X', '0x')),
    };
    expect(findMigrationFeature(features, SOURCE_PORTAL)).toEqual({
      id: 'fea-mig-susds-v6',
      executor: EXECUTOR,
      subsidy: SUBSIDY,
      payoutToken: DAI,
      destinationBridge: 'brg-susds-v6',
    });
  });

  it('throws when two features serve the portal', () => {
    const features = { a: migrationFeature(SOURCE_PORTAL), b: migrationFeature(SOURCE_PORTAL, OTHER_PORTAL) };
    expect(() => findMigrationFeature(features, SOURCE_PORTAL)).toThrow(/More than one migration feature.*a, b/);
  });

  it('throws when the matching feature misses its subsidy', () => {
    const feature = migrationFeature(SOURCE_PORTAL);
    const features = { a: { ...feature, contracts: { migrationExecutor: EXECUTOR } } };
    expect(() => findMigrationFeature(features, SOURCE_PORTAL)).toThrow(/migrationExecutorSubsidy/);
  });
});

describe('findMigrationExecution', () => {
  it('filters the Migrated events by the commitment and decodes the first one', async () => {
    const getLogs = vi.fn((_request: unknown) =>
      Promise.resolve([
        {
          transactionHash: TX_HASH,
          blockNumber: 12n,
          args: { flow: 1, recipientCommitment: COMMITMENT, migrated: 990n, tipRecipient: EXECUTOR, relayerTip: 10n },
        },
      ]),
    );
    const publicClient = { getLogs } as unknown as PublicClient;

    await expect(findMigrationExecution(publicClient, EXECUTOR, COMMITMENT, 5n)).resolves.toEqual({
      txHash: TX_HASH,
      blockNumber: 12n,
      flow: MigrationFlow.FrozenNotesRefund,
      migrated: 990n,
      relayerTip: 10n,
    });
    expect(getLogs).toHaveBeenCalledWith(
      expect.objectContaining({
        address: EXECUTOR,
        args: { recipientCommitment: COMMITMENT },
        fromBlock: 5n,
        toBlock: undefined,
        event: expect.objectContaining({ name: 'Migrated' }),
      }),
    );
  });

  it('returns undefined when no migration deposited under the commitment', async () => {
    const publicClient = { getLogs: () => Promise.resolve([]) } as unknown as PublicClient;
    await expect(findMigrationExecution(publicClient, EXECUTOR, COMMITMENT, 5n, 9n)).resolves.toBeUndefined();
  });
});
