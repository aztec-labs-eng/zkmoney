// The recovery of one scenario, as the destination asks the source for it: the calls of the frozen source portal that
// the source builds, checked against what the test asked, and the gas limit of the relay of each call.
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { buildMigrationExecutorCall } from '@obsidion/l1-contracts/migration_executor.js';
import { RELAY_GAS_LIMITS } from '@obsidion/l1-contracts/relay_gas_limits.js';
import { type RequiredScenario, noteCount } from '@obsidion/migration-lib/scenarios.js';
import { migrationRefundGasLimit } from '@obsidion/sdk';
import { type Address, type Hex, getAddress, zeroAddress } from 'viem';
import { expect } from 'vitest';

import type { DestinationCommitment } from './destinations.js';
import type { DirectMigration } from './direct_migration.js';
import { type MigrationContext, step } from './migration_step.js';
import type { SourceProcess } from './source_process.js';

/** A portal of the source deployment, as the source reports it. */
export interface SourcePortal {
  portal: Address;
  underlying: Address;
  plainWithdrawalExecutor?: Address;
}

/** The seed request of one scenario. A withdrawal scenario initiates a withdrawal to `recipient`. */
export function seedParams(s: RequiredScenario, recipient: () => Address) {
  const base = { id: s.id, portal: s.portal, amount: String(s.amount) };
  switch (s.recovery) {
    case 'frozen-notes':
      return { ...base, recovery: s.recovery, notes: noteCount(s) };
    case 'frozen-deposit':
    case 'unprocessed-deposit':
      return { ...base, recovery: s.recovery };
    case 'withdrawal':
      return { ...base, recovery: s.recovery, recipient: recipient().toLowerCase(), relayerTip: String(s.relayerTip) };
  }
}

/**
 * Builds the scenario's recovery with the source's code, and checks what it encoded against what the test asked. The
 * recovery pays `recipient`, and the scenario's tip to `tipRecipient`. Returns one call of the source portal for each
 * proof.
 */
export async function buildRecovery(
  runner: SourceProcess,
  sourcePortal: SourcePortal,
  scenario: RequiredScenario,
  { recipient, tipRecipient }: { recipient: Address; tipRecipient: Address },
  context: MigrationContext,
): Promise<Hex[]> {
  const built = await step(context, 'build the recovery with the source code', () =>
    runner.call('buildRecovery', {
      id: scenario.id,
      recipient: recipient.toLowerCase(),
      relayerTip: String(scenario.relayerTip),
      tipRecipient: tipRecipient.toLowerCase(),
    }),
  );
  if (built.recipient === undefined || built.relayerTip === undefined) {
    throw new Error('The runner did not report the recipient and the tip of a recovery through its executor');
  }
  // Both sides must agree on what the source encoded: the recipient, the amount and the tip.
  expect(built.recovery).toBe(scenario.recovery);
  expect(getAddress(built.recipient)).toBe(getAddress(recipient));
  expect(BigInt(built.amount)).toBe(scenario.amount);
  expect(BigInt(built.relayerTip)).toBe(scenario.relayerTip);
  expect(getAddress(built.tipRecipient)).toBe(getAddress(tipRecipient));
  // From protocol 2, the runner also reports the executor that the proofs commit to. One that lists a plain withdrawal
  // executor pays through it.
  if ('executor' in built && sourcePortal.plainWithdrawalExecutor) {
    expect(getAddress(built.executor)).toBe(sourcePortal.plainWithdrawalExecutor);
  }
  // One call for each proof: the source splits notes that one proof cannot hold.
  const proofs =
    scenario.recovery === 'frozen-notes' ? Math.ceil(noteCount(scenario) / runner.hello.maxNotesPerRefund) : 1;
  expect(built.operations).toHaveLength(proofs);
  return built.operations.map(operation => {
    expect(getAddress(operation.target)).toBe(sourcePortal.portal);
    return operation.calldata as Hex;
  });
}

/**
 * Builds the scenario's direct migration with the source's code: a refund that names the destination's
 * `MigrationExecutor`, with the wallet's user payload, which deposits under `commitment` and tips nobody. It checks
 * what the proofs commit to, and returns the call of the source portal.
 */
export async function buildDirectRecovery(
  runner: SourceProcess,
  sourcePortal: SourcePortal,
  scenario: RequiredScenario,
  { commitment, migration }: { commitment: DestinationCommitment; migration: DirectMigration },
  context: MigrationContext,
): Promise<Hex[]> {
  const call = buildMigrationExecutorCall({
    executor: EthAddress.fromString(migration.executor),
    recipientCommitment: commitment.recipientCommitment,
  });
  const userPayload = `0x${call.userPayload.toString('hex')}`;
  const built = await step(context, 'build the direct migration with the source code', () =>
    runner.call('buildRecovery', {
      id: scenario.id,
      tipRecipient: zeroAddress,
      executorCall: { executor: migration.executor.toLowerCase(), userPayload },
    }),
  );
  expect(built.recovery).toBe(scenario.recovery);
  expect(BigInt(built.amount)).toBe(scenario.amount);
  expect(built.tipRecipient).toBe(zeroAddress);
  if (!('executor' in built)) {
    throw new Error('The runner did not report the executor that its proofs commit to');
  }
  // The proofs commit to the destination's executor and to the payload that deposits under the user's commitment.
  expect(getAddress(built.executor)).toBe(migration.executor);
  expect(built.userPayload).toBe(userPayload);
  expect(built.recipient).toBeUndefined();
  // A direct scenario fits in one proof, so it makes one deposit into the destination portal.
  expect(built.operations).toHaveLength(1);
  return built.operations.map(operation => {
    expect(getAddress(operation.target)).toBe(sourcePortal.portal);
    return operation.calldata as Hex;
  });
}

/**
 * The gas limit of the relay of proof `index` of `scenario`'s recovery: the wallet's limit of a refund. A frozen
 * portal's withdrawal has no measured limit, so its relay takes the cap of its target.
 */
export function recoveryGasLimit(scenario: RequiredScenario, index: number, maxNotesPerRefund: number): bigint {
  switch (scenario.recovery) {
    case 'withdrawal':
      return RELAY_GAS_LIMITS.MIGRATION_CAP;
    case 'frozen-notes':
      return migrationRefundGasLimit(
        'note',
        Math.min(maxNotesPerRefund, noteCount(scenario) - index * maxNotesPerRefund),
      );
    default:
      return migrationRefundGasLimit(scenario.recovery, 1);
  }
}
