import { Fr } from '@aztec-labs/aztec.js/fields';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import { OxidePortalAbi } from '@oxide/l1-contracts';

import {
  type RecordUpdate,
  type RecordUpdateResult,
  readRecordUpdateResult,
} from '@obsidion/app-client/record_update.js';
import { EntryPointAbi } from '@obsidion/l1-contracts/abis/EntryPoint.js';
import { ErrorsAbi } from '@obsidion/l1-contracts/abis/Errors.js';
import { MetadataV2RegistryAbi } from '@obsidion/l1-contracts/abis/MetadataV2Registry.js';
import { NamePortalAbi } from '@obsidion/l1-contracts/abis/NamePortal.js';
import { encodeR1UserOpSignature } from '@obsidion/l1-contracts/account.js';
import {
  encodeSetUserRecord,
  getUserRecord,
  userRecordStateHash,
} from '@obsidion/l1-contracts/account_metadata_registry.js';
import { CANONICAL_ENTRY_POINT_V08, getAccountNonce } from '@obsidion/l1-contracts/entrypoint.js';
import { readNameOf, readUserAddress } from '@obsidion/l1-contracts/name_registry.js';
import { readMetadataStateHash } from '@obsidion/l1-contracts/registration_controller.js';
import { resolveWithProof } from '@obsidion/l1-contracts/sipa_resolver.js';
import { generateResolutionProof } from '@obsidion/resolver-proof/index.js';
import {
  BaseError,
  type Hex,
  bytesToHex,
  createWalletClient,
  decodeAbiParameters,
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  getContract,
  http,
  keccak256,
  parseAbiParameters,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  MetadataMigrationHarness,
  type MigrationScenario,
  type RecordMigrationFixture,
  nameNotificationContentHash,
} from './test_utils/migration/metadata_migration.js';
import {
  CIRCUIT_RESOLVER_PRIVATE_KEY,
  RESOLVER_OPERATOR_PUBLIC_KEY,
  USER_PUBLIC_KEY,
} from './test_utils/resolver/name_resolution.js';

const TIMEOUT = 600_000;
const logger = getLogger();

/**
 * Migrations of a tag-only account, with no funds at all, by a record update: the account's passkey signs one zero-fee
 * user operation that writes the record and notifies L2. aztec-relay's relayer runs it through the RelayExecutor, and
 * the relay balance of the app that asks pays for it.
 *
 * | Rollup | Schema  | The record update                                                   |
 * | ------ | ------- | ------------------------------------------------------------------- |
 * | new    | current | overwrites the existing record                                      |
 * | new    | v2      | writes the record into the new registry of a new schema             |
 * | same   | v2      | changes the schema, and keeps the L2 address and the rollup version |
 */
const RECORD_CASES = [
  { rollup: 'new', schema: 'current', accountIndex: 1 },
  { rollup: 'new', schema: 'v2', accountIndex: 2 },
  { rollup: 'same', schema: 'v2', accountIndex: 3 },
] as const satisfies readonly MigrationScenario[];

describe('e2e_record_update', () => {
  let harness: MetadataMigrationHarness;
  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    harness = await MetadataMigrationHarness.create();
  }, TIMEOUT);

  afterAll(async () => {
    await harness?.teardown();
  });

  it.each(RECORD_CASES)(
    'rewrites the $schema record on the $rollup rollup with one zero-fee user operation, from no funds',
    async scenario => {
      const { publicClient, relay } = harness;
      const fixture = await harness.prepareRecordMigration(scenario);
      await expectNoFunds(harness, fixture);
      const relayerBalanceBefore = await fixture.source.token.read.balanceOf([relay.relayerAddress]);
      const fromBlock = await publicClient.getBlockNumber();
      const update = await harness.recordUpdate(fixture);
      const call = await harness.recordUpdateCall(fixture, update);
      expect(await readRecordUpdateResult(publicClient, update, { fromBlock })).toEqual({
        status: 'not-run',
        nonceUsed: false,
      });
      const { requestId } = await harness.requestRecordUpdate(fixture, call);
      const execution = await relay.waitForExecution(requestId);
      const result = await readRecordUpdateResult(publicClient, update, { fromBlock });
      await expectRecordUpdated(harness, fixture, update, result, scenario.schema);
      expect(succeeded(result).txHash).toBe(execution.txHash);
      // The call paid the relayer no tokens, and the account paid nothing.
      expect(await fixture.source.token.read.balanceOf([relay.relayerAddress])).toBe(relayerBalanceBefore);
      await expectNoFunds(harness, fixture);
      expect(
        await getContract({
          address: fixture.destination.portal.address.toString() as Hex,
          abi: OxidePortalAbi,
          client: publicClient,
        }).getEvents.Deposit({}, { fromBlock: 0n }),
      ).toHaveLength(0);
      expect(await fixture.source.token.getEvents.Transfer({ to: fixture.owner }, { fromBlock: 0n })).toHaveLength(0);
      expect(await fixture.source.token.getEvents.Transfer({ from: fixture.owner }, { fromBlock: 0n })).toHaveLength(0);
      await expectDestinationResolves(harness, fixture, scenario.accountIndex);
    },
  );

  it(
    'reports a record update whose account call fails, and the account recovers with a new signature',
    async () => {
      const { setup, publicClient, rollupVersion, notification, relay } = harness;
      const fixture = await harness.prepareRecordMigration({ rollup: 'new', schema: 'current', accountIndex: 4 });
      const { owner, sourceRegistry, sourceRecord, recipient, namePortal, nameHash, bootstrap } = fixture;
      // A public key that is not on the curve makes the registry write revert, so the wallet's check refuses it.
      const record = { ...fixture.record, publicKey: { x: 5n, y: fixture.record.publicKey.y } };
      const failing = await harness.recordUpdate(fixture, {
        record,
        write: { data: encodeSetUserRecord(owner, record), stateHash: userRecordStateHash(record) },
      });
      const refusal = await harness.recordUpdateCall(fixture, failing).catch((err: unknown) => err);
      expect(refusal).toMatchObject({ message: "The record update's account call reverts" });
      expect(revertOf(refusal)).toBe('AccountMetadataRegistry__InvalidPublicKey');
      // The test encodes the call itself. This stands for a change of the chain between the check and the relay.
      const signature = encodeR1UserOpSignature(failing.keyIndex, harness.signRecordUpdate(fixture, failing));
      const handleOps = encodeFunctionData({
        abi: EntryPointAbi,
        functionName: 'handleOps',
        args: [[{ ...failing.userOp, signature }], owner],
      });
      const fromBlock = await publicClient.getBlockNumber();
      const { requestId } = await harness.requestRecordUpdate(fixture, {
        to: CANONICAL_ENTRY_POINT_V08,
        data: handleOps,
      });
      await relay.waitForExecution(requestId);

      // The relayer's transaction succeeded, but the account call failed and used the nonce.
      const failed = await readRecordUpdateResult(publicClient, failing, { fromBlock });
      if (failed.status !== 'failed') {
        throw new Error(`The failing record update reported ${failed.status}`);
      }
      expect(decodeErrorResult({ abi: ErrorsAbi, data: failed.revertReason }).errorName).toBe(
        'AccountMetadataRegistry__InvalidPublicKey',
      );
      expect(await getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, owner)).toBe(failing.userOp.nonce + 1n);
      expect(await getUserRecord(publicClient, sourceRegistry, owner)).toEqual(sourceRecord);
      expect(await harness.nameNotifications(fixture)).toHaveLength(0);

      logger.info('An operator pays for the name notification on L1');
      const operator = privateKeyToAccount(generatePrivateKey());
      await setup.context.cheatCodes.eth.setBalance(EthAddress.fromString(operator.address), 10n ** 18n);
      const operatorClient = createWalletClient({
        account: operator,
        chain: setup.context.deployL1ContractsValues.l1Client.chain,
        transport: http(getL1RpcUrl(setup)),
      });
      const notifyHash = await operatorClient.writeContract({
        address: namePortal,
        abi: NamePortalAbi,
        functionName: 'notify',
        args: [owner, notification.address.toString() as Hex, rollupVersion],
      });
      expect((await publicClient.waitForTransactionReceipt({ hash: notifyHash })).status).toBe('success');
      const [notified] = await harness.nameNotifications(fixture);
      await setup.makeInboxMessageConsumable(Fr.fromString(notified.args.key!));
      await notification.methods
        .consume(
          nameNotificationContentHash(bootstrap.address, nameHash),
          EthAddress.fromString(namePortal),
          notified.args.index!,
        )
        .send({ from: recipient });

      logger.info('The wallet signs the record update again, with the new nonce');
      const retry = await harness.sendRecordUpdate(fixture);
      expect(retry.update.userOp.nonce).toBe(failing.userOp.nonce + 1n);
      await relay.waitForExecution(retry.requestId);
      const result = await readRecordUpdateResult(publicClient, retry.update, { fromBlock });
      expect(result).toMatchObject({ status: 'succeeded', recordHeld: true });
      expect(await getUserRecord(publicClient, sourceRegistry, owner)).toEqual(fixture.record);
    },
    TIMEOUT,
  );

  it(
    'asks again for a record update that never ran, with the same signature',
    async () => {
      const { setup, publicClient, relay } = harness;
      const fixture = await harness.prepareRecordMigration({ rollup: 'new', schema: 'current', accountIndex: 5 });
      const update = await harness.recordUpdate(fixture);
      const call = await harness.recordUpdateCall(fixture, update);
      const fromBlock = await publicClient.getBlockNumber();
      const missed = await harness.requestRecordUpdate(fixture, call);
      await setup.waitForReceiptProven(missed.receipt);
      // A relayer without state reads the requests after the proven tip, so no relayer reads this one.
      await relay.restartRelayer();
      expect(await readRecordUpdateResult(publicClient, update, { fromBlock })).toEqual({
        status: 'not-run',
        nonceUsed: false,
      });
      // The wallet checks the signed update before each request, and the call it asks for is the same.
      expect(await harness.recordUpdateCall(fixture, update)).toEqual(call);
      const again = await harness.requestRecordUpdate(fixture, call);
      const execution = await relay.waitForExecution(again.requestId);
      expect(await relay.executed(missed.requestId)).toBe(false);
      expect(await readRecordUpdateResult(publicClient, update, { fromBlock })).toMatchObject({
        status: 'succeeded',
        recordHeld: true,
        txHash: execution.txHash,
      });
    },
    TIMEOUT,
  );
});

/** The result of a record update that succeeded, or throw. */
function succeeded(result: RecordUpdateResult) {
  if (result.status !== 'succeeded') {
    throw new Error(`The record update reported ${result.status}`);
  }
  return result;
}

/** The name of the contract error that made the wallet's check refuse a record update. */
function revertOf(refusal: unknown): string {
  const cause = refusal instanceof Error ? refusal.cause : undefined;
  const reverted =
    cause instanceof BaseError ? cause.walk(err => typeof (err as { data?: unknown }).data === 'string') : null;
  if (!reverted) {
    throw new Error(`The refusal carries no revert data: ${String(refusal)}`);
  }
  return decodeErrorResult({ abi: ErrorsAbi, data: (reverted as { data?: Hex }).data! }).errorName;
}

/** The tag-only account holds nothing: no ETH and no tokens on L1, and no portal funds on L1 or L2. */
async function expectNoFunds(harness: MetadataMigrationHarness, fixture: RecordMigrationFixture): Promise<void> {
  const { owner, source, destination, sourceRecipient, recipient } = fixture;
  expect(await harness.publicClient.getBalance({ address: owner })).toBe(0n);
  expect(await source.token.read.balanceOf([owner])).toBe(0n);
  expect(await source.getPortalBalance()).toBe(0n);
  expect(await destination.getPortalBalance()).toBe(0n);
  expect(await source.getPrivateBalance(sourceRecipient)).toBe(0n);
  expect(await destination.getPrivateBalance(recipient)).toBe(0n);
}

/**
 * Checks the record after a record update: the record, its state hash, the name, and one name notification that L2
 * consumes. Also checks the user operation: it used the nonce and cost nothing.
 */
async function expectRecordUpdated(
  harness: MetadataMigrationHarness,
  fixture: RecordMigrationFixture,
  update: RecordUpdate,
  result: RecordUpdateResult,
  schema: MigrationScenario['schema'],
): Promise<void> {
  const { publicClient, rollupVersion, nameRegistry, notification, setup } = harness;
  const { owner, nameHash, destinationRegistry, sourceRegistry, sourceRecord, controller, record, tag, metadata } =
    fixture;
  const { txHash, notification: notified } = succeeded(result);
  expect(result).toMatchObject({ recordHeld: true });
  expect(await getUserRecord(publicClient, destinationRegistry, owner)).toEqual(record);
  expect(await readMetadataStateHash(publicClient, controller, owner)).toBe(keccak256(metadata));
  if (schema === 'v2') {
    expect(
      await publicClient.readContract({
        address: destinationRegistry,
        abi: MetadataV2RegistryAbi,
        functionName: 'migrationTags',
        args: [owner],
      }),
    ).toBe(tag);
    expect(await getUserRecord(publicClient, sourceRegistry, owner)).toEqual(sourceRecord);
  } else {
    expect(destinationRegistry).toBe(sourceRegistry);
  }
  expect(await readNameOf(publicClient, nameRegistry, owner)).toBe(nameHash);
  expect(await readUserAddress(publicClient, nameRegistry, nameHash)).toBe(owner);
  expect(await getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, owner)).toBe(update.userOp.nonce + 1n);

  // The relayer sent the operation through the RelayExecutor, and the EntryPoint charged the account nothing.
  const tx = await publicClient.getTransaction({ hash: txHash });
  expect(getAddress(tx.from)).toBe(getAddress(harness.relay.relayerAddress));
  expect(getAddress(tx.to!)).toBe(getAddress(harness.relay.executor));
  const [execution] = await publicClient.getContractEvents({
    address: CANONICAL_ENTRY_POINT_V08,
    abi: EntryPointAbi,
    eventName: 'UserOperationEvent',
    args: { userOpHash: update.userOpHash },
    fromBlock: 0n,
  });
  expect(execution.args.success).toBe(true);
  expect(execution.args.actualGasCost).toBe(0n);

  const notifications = await harness.nameNotifications(fixture);
  expect(notifications).toHaveLength(1);
  const [{ args }] = notifications;
  expect(args.nameHash).toBe(nameHash);
  expect(args.l2Recipient).toBe(notification.address.toString());
  expect(args.rollupVersion).toBe(rollupVersion);
  expect({ key: args.key, index: args.index }).toEqual(notified);
  await setup.makeInboxMessageConsumable(Fr.fromString(notified.key));
  const consume = () =>
    notification.methods.consume(
      nameNotificationContentHash(fixture.bootstrap.address, nameHash),
      EthAddress.fromString(fixture.namePortal),
      notified.index,
    );
  await consume().send({ from: fixture.recipient });
  await expect(consume().simulate({ from: fixture.recipient })).rejects.toThrow(
    /L1-to-L2 message is already nullified/,
  );
}

/** The destination resolver resolves the account's name to the deposit SIPA of today's resolution. */
async function expectDestinationResolves(
  harness: MetadataMigrationHarness,
  fixture: Pick<RecordMigrationFixture, 'recipient' | 'owner' | 'record' | 'nameHash'>,
  accountIndex: number,
): Promise<void> {
  const { publicClient } = harness;
  const { recipient, record, nameHash } = fixture;
  logger.info('Generating and verifying the destination resolver response');
  const resolver = await harness.destinationResolver();
  const { day, commitment, predicted } = await harness.expectedResolution(fixture, accountIndex);
  const proof = await generateResolutionProof({
    day,
    nonce: accountIndex,
    userPublicKey: USER_PUBLIC_KEY,
    resolverPublicKey: RESOLVER_OPERATOR_PUBLIC_KEY,
    userL2Address: recipient,
    resolverPrivateKey: CIRCUIT_RESOLVER_PRIVATE_KEY,
  });
  expect(proof.publicInputs[0]).toBe(commitment);
  expect(proof.publicInputs[6]).toBe(record.l2Address);
  const response = encodeAbiParameters(parseAbiParameters('bytes,bytes32[],address'), [
    bytesToHex(proof.proof),
    proof.publicInputs,
    predicted,
  ]);
  const resolved = await resolveWithProof(
    publicClient,
    resolver,
    response,
    encodeAbiParameters(parseAbiParameters('bytes32, bool'), [nameHash, false]),
  );
  expect(decodeAbiParameters(parseAbiParameters('address'), resolved)[0]).toBe(predicted);
}
