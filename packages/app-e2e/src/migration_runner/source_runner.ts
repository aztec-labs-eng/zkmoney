import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { createExtendedL1Client } from '@aztec-labs/ethereum/client';
import type { ViemClient } from '@aztec-labs/ethereum/types';
import { Buffer32 } from '@aztec-labs/foundation/buffer';
import { SecretValue } from '@aztec-labs/foundation/config';
import { sha256 } from '@aztec-labs/foundation/crypto/sha256';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import type { TxHash, TxReceipt } from '@aztec-labs/stdlib/tx';

import {
  type AztecNodeRpcServer,
  startAztecNodeRpcServer,
  stopAztecNodeRpcServer,
} from '@oxide/end-to-end/dest/src/test_utils/aztec_node_rpc.js';
import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import type { DepositHandle } from '@oxide/end-to-end/dest/src/test_utils/portal/portal.js';
import { OxidePortalAbi, OxidePortalContract, TestERC20Abi } from '@oxide/l1-contracts';
import { resolveArchive } from '@oxide/oxide-client/archive_ref.js';
import {
  buildRefundFrozenDepositsCalldata,
  buildRefundFrozenNotesCalldata,
  buildRefundUnprocessedDepositCalldata,
  buildWithdrawalFinalizationCalldata,
} from '@oxide/oxide-client/atlatl/index.js';
import type { ChainDataSource } from '@oxide/oxide-client/chain_data_source.js';
import { getRefundableFrozenNotes } from '@oxide/oxide-client/frozen_notes.js';
import { portalInboxMessageLog } from '@oxide/oxide-client/l1_to_l2_history.js';
import { signMigrationOf } from '@oxide/oxide-client/sign_migration.js';
import type { NullificationEffectData } from '@oxide/oxide-client/token_operations_collector.js';
import { type VerifiedWithdrawalInTx, verifyWithdrawalInTx } from '@oxide/oxide-client/withdrawal_in_tx.js';
import { P256PublicKey } from '@oxide/oxide-lib/encryption.js';
import { toOutboxWithdrawal } from '@oxide/oxide-lib/withdrawal_finalization_data.js';
import { MAX_FROZEN_NOTES_PER_REFUND } from '@oxide/refund-proof/frozen_notes_refund/types.js';
import { captureSnapshot } from '@oxide/snapshot-service/capture.js';
import { createCaptureSources } from '@oxide/snapshot-service/capture_sources.js';
import { SnapshotReader } from '@oxide/snapshot-service/snapshot_reader.js';
import { type SnapshotServer, startSnapshotServer } from '@oxide/snapshot-service/snapshot_server.js';
import { createSnapshotClient } from '@oxide/snapshot-service/snapshot_service.js';
import { verifySnapshot } from '@oxide/snapshot-service/verify.js';

import {
  type ExecutorCall,
  decodeExecutorRelayerPayload,
  encodeExecutorRelayerPayload,
} from '@obsidion/l1-contracts/executor.js';
import {
  buildPlainExecutorCall,
  decodePlainWithdrawalPayload,
} from '@obsidion/l1-contracts/plain_withdrawal_executor.js';
import type { Params, ProtocolVersion, RecoveryKind, Result } from '@obsidion/migration-lib/protocol.js';
import type { RunnerHandlers } from '@obsidion/migration-lib/runner_server.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Hex, decodeFunctionData, getContract } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { becomeMinterOf } from '../test_utils/inter_rollup/cutover.js';
import { getL1PrivateKey } from '../test_utils/l1/l1.js';
import type { Portal } from '../test_utils/portal/portal.js';
import { PortalFactory } from '../test_utils/portal/portal_factory.js';
import { RollupSetup } from '../test_utils/rollup/rollup_setup.js';

const RECOVERY_KINDS: RecoveryKind[] = ['frozen-notes', 'frozen-deposit', 'unprocessed-deposit', 'withdrawal'];

const PUBLISHER_KEY_INDEX = 7;

const MAX_SCENARIOS = 16;

const PORTAL_MINT = 10n ** 24n;

interface SeededScenario {
  id: string;
  recovery: RecoveryKind;
  portal: Portal;
  owner: AztecAddress;
  outsideOwner: boolean;
  amount: bigint;
  deposit?: DepositHandle;
  noteCount?: number;
  notes?: NullificationEffectData[];
  withdrawal?: { recipient: EthAddress; relayerTip: bigint; txHash?: TxHash };
  recovered?: VerifiedWithdrawalInTx[];
}

interface FoundWithdrawal {
  portal: string;
  withdrawal: VerifiedWithdrawalInTx;
  amount: bigint;
  recipient: EthAddress;
  relayerTip: bigint;
  finalized: boolean;
}

const logger = getLogger();

function lower(value: string): Hex {
  return value.toLowerCase() as Hex;
}

function bytes32(value: { toString(): string }): Hex {
  return lower(value.toString());
}

export class SourceRunner {
  private l1RpcUrl?: string;
  private rollup?: RollupSetup;
  private nodeRunning = false;
  private nodeRpc?: AztecNodeRpcServer;
  private readonly portals = new Map<string, Portal>();
  private readonly scenarios = new Map<string, SeededScenario>();
  private snapshotDir?: string;
  private snapshotReader?: SnapshotReader;
  private snapshotServer?: SnapshotServer;
  private chain?: ChainDataSource;

  handlers(): RunnerHandlers {
    return {
      hello: (_, protocol) => this.hello(protocol),
      start: params => this.start(params),
      seed: params => this.seed(params),
      freeze: params => this.freeze(params),
      capture: params => this.capture(params),
      detectWithdrawals: () => this.detectWithdrawals(),
      buildRecovery: params => this.buildRecovery(params),
      shutdown: () => this.shutdown(),
    };
  }

  hello(protocol: ProtocolVersion): Promise<Result<'hello'>> {
    const oxideCommit = process.env.OXIDE_MIGRATION_RUNNER_COMMIT;
    const aztecVersion = process.env.OXIDE_MIGRATION_RUNNER_AZTEC_VERSION;
    if (!oxideCommit || !aztecVersion) {
      throw new Error('The artifact must set OXIDE_MIGRATION_RUNNER_COMMIT and OXIDE_MIGRATION_RUNNER_AZTEC_VERSION');
    }
    return Promise.resolve({
      protocol,
      oxideCommit,
      aztecVersion,
      migrationKinds: ['inter-rollup'],
      recoveryKinds: RECOVERY_KINDS,
      maxNotesPerRefund: MAX_FROZEN_NOTES_PER_REFUND,
      readPaths: ['live-node', 'snapshot'],
    });
  }

  async start({ l1RpcUrl, l1ChainId, portals }: Params<'start'>): Promise<Result<'start'>> {
    if (this.rollup) {
      throw new Error('The source is already started');
    }
    this.l1RpcUrl = l1RpcUrl;
    this.rollup = await RollupSetup.create({
      accounts: { amount: 1 + MAX_SCENARIOS },
      setupOptions: {
        l1RpcUrls: [l1RpcUrl],
        sequencerPublisherPrivateKeys: [new SecretValue(getL1PrivateKey(PUBLISHER_KEY_INDEX))],
        aztecProofSubmissionEpochs: 16,
      },
      keepPriceFeed: true,
    });
    this.nodeRunning = true;
    const { deployL1ContractsValues } = this.rollup.context;
    if (String(deployL1ContractsValues.l1Client.chain.id) !== l1ChainId) {
      throw new Error(
        `The L1 at ${l1RpcUrl} has chain id ${deployL1ContractsValues.l1Client.chain.id}, not ${l1ChainId}`,
      );
    }
    this.nodeRpc = await startAztecNodeRpcServer(this.rollup);
    const factory = new PortalFactory(this.rollup);
    const entries = [];
    for (const { label, underlying, teeSigners = [] } of portals) {
      logger.info(`Deploying source portal ${label}`);
      const token = underlying === undefined ? undefined : await this.mintableToken(underlying);
      const portal = await factory.deployPortal({ mintAmount: PORTAL_MINT, token });
      for (const keys of teeSigners) {
        logger.info(`Registering a TEE signer of the host on source portal ${label}`);
        await portal.registerPeerKeys({
          publicKey: { x: Buffer32.fromString(keys.publicKey.x), y: Buffer32.fromString(keys.publicKey.y) },
          encryptionPublicKey: P256PublicKey.fromCoordinates({
            x: Buffer32.fromString(keys.encryptionPublicKey.x),
            y: Buffer32.fromString(keys.encryptionPublicKey.y),
          }),
        });
      }
      this.portals.set(label, portal);
      entries.push({
        label,
        portal: lower(portal.portal.address.toString()),
        underlying: lower(portal.token.address),
        l2Token: bytes32(portal.contract.address),
        plainWithdrawalExecutor: lower(portal.plainWithdrawalExecutor.address.toString()),
      });
    }
    return {
      rollupVersion: String(deployL1ContractsValues.rollupVersion),
      rollup: lower(this.rollup.rollup.address),
      registry: lower(deployL1ContractsValues.l1ContractAddresses.registryAddress.toString()),
      portals: entries,
      nodeUrl: this.nodeRpc.url,
    };
  }

  private async mintableToken(address: string) {
    const rollup = this.requireRollup();
    await becomeMinterOf(rollup, address as Hex);
    return getContract({
      address: address as Hex,
      abi: TestERC20Abi,
      client: rollup.context.deployL1ContractsValues.l1Client,
    });
  }

  async seed({ scenarios }: Params<'seed'>): Promise<Result<'seed'>> {
    const rollup = this.requireRollup();
    if (this.scenarios.size > 0) {
      throw new Error('The source is already seeded');
    }
    if (scenarios.length > MAX_SCENARIOS) {
      throw new Error(`This runner seeds at most ${MAX_SCENARIOS} scenarios`);
    }
    const [sender, ...owners] = rollup.context.accounts;
    for (const scenario of scenarios) {
      if ('owner' in scenario && scenario.owner && !(await AztecAddress.fromStringUnsafe(scenario.owner).isValid())) {
        throw new Error(
          `Scenario ${scenario.id} names the owner ${scenario.owner}, which is not a valid Aztec address`,
        );
      }
    }
    const seeded = scenarios.map((scenario, index): SeededScenario => {
      const portal = this.portals.get(scenario.portal);
      if (!portal) {
        throw new Error(`Scenario ${scenario.id} names portal ${scenario.portal}, which the source did not start`);
      }
      if (this.scenarios.has(scenario.id)) {
        throw new Error(`Scenario ${scenario.id} is seeded twice`);
      }
      const outsideOwner = 'owner' in scenario ? scenario.owner : undefined;
      const entry: SeededScenario = {
        id: scenario.id,
        recovery: scenario.recovery,
        amount: BigInt(scenario.amount),
        portal,
        owner: outsideOwner ? AztecAddress.fromStringUnsafe(outsideOwner) : owners[index],
        outsideOwner: outsideOwner !== undefined,
        noteCount: scenario.recovery === 'frozen-notes' ? scenario.notes : undefined,
        withdrawal:
          scenario.recovery === 'withdrawal'
            ? { recipient: EthAddress.fromString(scenario.recipient), relayerTip: BigInt(scenario.relayerTip) }
            : undefined,
      };
      this.scenarios.set(scenario.id, entry);
      return entry;
    });

    const anchored = seeded.filter(s => s.recovery !== 'unprocessed-deposit');
    const notes = seeded.filter(s => s.recovery === 'frozen-notes');
    logger.info('Depositing the frozen-note and frozen-deposit funds');
    const noteDeposits = new Map<string, DepositHandle>();
    for (const scenario of anchored) {
      const recipient = scenario.recovery === 'frozen-notes' ? sender : scenario.owner;
      const deposit = await scenario.portal.depositFor(recipient, scenario.amount);
      if (scenario.recovery !== 'frozen-deposit') {
        noteDeposits.set(scenario.id, deposit);
      } else {
        scenario.deposit = deposit;
      }
    }
    const keys = [...noteDeposits.values(), ...anchored.flatMap(s => s.deposit ?? [])].map(d => d.messageKey);
    if (keys.length > 0) {
      await rollup.makeInboxMessageConsumable(...keys);
    }
    let anchor: TxReceipt | undefined;
    for (const scenario of notes) {
      const count = scenario.noteCount ?? 1;
      logger.info(`Giving ${scenario.id} its owner ${count} settled notes`);
      await scenario.portal.store(noteDeposits.get(scenario.id)!);
      const each = scenario.amount / BigInt(count);
      for (let i = 0; i < count; i++) {
        const amount = i === count - 1 ? scenario.amount - each * BigInt(count - 1) : each;
        anchor = await scenario.portal.transfer(sender, scenario.owner, amount);
      }
    }
    for (const scenario of seeded.filter(s => s.recovery === 'withdrawal')) {
      const { recipient, relayerTip } = scenario.withdrawal!;
      logger.info(`Initiating ${scenario.id}'s withdrawal to ${recipient}. Nobody finalizes it before the freeze.`);
      await scenario.portal.store(noteDeposits.get(scenario.id)!);
      const { receipt } = await scenario.portal.withdraw(scenario.owner, recipient, scenario.amount, relayerTip);
      scenario.withdrawal!.txHash = receipt.txHash;
      anchor = receipt;
    }
    if (anchor) {
      await rollup.waitForReceiptProven(anchor);
    } else {
      await rollup.advanceAndProveEpoch();
    }

    for (const scenario of seeded.filter(s => s.recovery === 'unprocessed-deposit')) {
      logger.info(`Depositing ${scenario.id} and letting an L2 block insert it without proving`);
      scenario.deposit = await scenario.portal.depositFor(scenario.owner, scenario.amount);
      await rollup.makeInboxMessageConsumable(scenario.deposit.messageKey);
      if (await rollup.isL1ToL2MessageProven(scenario.deposit.messageKey)) {
        throw new Error(`The unprocessed deposit of ${scenario.id} is in a proven block`);
      }
    }
    return {
      scenarios: seeded.map(s => ({
        id: s.id,
        owner: bytes32(s.owner),
        ...(s.recovery === 'frozen-notes' ? { sender: bytes32(sender) } : {}),
      })),
    };
  }

  async freeze({ portal: label }: Params<'freeze'>): Promise<Result<'freeze'>> {
    const rollup = this.requireRollup();
    const portal = this.requirePortal(label);
    const caller = privateKeyToAccount(generatePrivateKey());
    await rollup.context.cheatCodes.eth.setBalance(EthAddress.fromString(caller.address), 10n ** 18n);
    const client = createExtendedL1Client(
      [this.l1RpcUrl!],
      caller,
      rollup.context.deployL1ContractsValues.l1Client.chain,
    );
    const { txHash, receipt } = await new OxidePortalContract(
      client as unknown as ViemClient,
      portal.portal.address,
    ).freeze({ waitForReceipt: true });
    if (receipt?.status !== 'success') {
      throw new Error(`The freeze transaction ${txHash} did not succeed`);
    }
    return {
      frozenBy: lower(caller.address),
      txHash: lower(txHash),
      checkpointNumber: String(await portal.portal.getFreezeCheckpointNumber()),
      archiveRoot: bytes32(await portal.portal.getFreezeArchive()),
    };
  }

  async capture({ readFrom }: Params<'capture'>): Promise<Result<'capture'>> {
    const rollup = this.requireRollup();
    if (this.chain) {
      throw new Error('The frozen chain is already captured');
    }
    const frozenRoots = new Set<string>();
    for (const portal of this.portals.values()) {
      const root = await portal.portal.getFreezeArchive();
      if (root.isZero()) {
        throw new Error(`Portal ${portal.portal.address} is not frozen, so there is no frozen chain to read`);
      }
      frozenRoots.add(root.toString());
    }
    if (frozenRoots.size !== 1) {
      throw new Error(`The source portals froze at different archives: ${[...frozenRoots].join(', ')}`);
    }
    const [frozenRoot] = frozenRoots;

    const discovered = [];
    for (const scenario of this.scenarios.values()) {
      if (scenario.recovery !== 'frozen-notes' || scenario.outsideOwner) {
        continue;
      }
      const { portal, owner } = scenario;
      scenario.notes = await getRefundableFrozenNotes(
        portal.portal,
        portal.contract,
        rollup.context.aztecNode,
        owner,
        portal.resolveSpendMetadata,
      );
      const amount = scenario.notes.reduce((sum, note) => sum + note.amount.toBigInt(), 0n);
      discovered.push({ id: scenario.id, noteCount: scenario.notes.length, amount: String(amount) });
    }
    for (const scenario of this.scenarios.values()) {
      if (scenario.withdrawal?.txHash) {
        scenario.recovered = await scenario.portal.recoverWithdrawals(scenario.owner, scenario.withdrawal.txHash);
      }
    }

    const chain = readFrom === 'live-node' ? rollup.context.aztecNode : await this.serveSnapshot(rollup);
    const frozen = await resolveArchive(chain, Fr.fromHexString(frozenRoot));
    for (const portal of this.portals.values()) {
      const checkpoint = await portal.portal.getFreezeCheckpointNumber();
      if (BigInt(checkpoint) !== BigInt(frozen.checkpointNumber)) {
        throw new Error(
          `The frozen chain (${readFrom}) holds the freeze archive at checkpoint ${frozen.checkpointNumber}, but ` +
            `portal ${portal.portal.address} froze at checkpoint ${checkpoint}`,
        );
      }
    }
    this.chain = chain;
    const url = readFrom === 'live-node' ? this.nodeRpc!.url : this.snapshotServer!.url;
    return {
      frozenChain: { archiveRoot: bytes32(frozenRoot), checkpointNumber: String(frozen.checkpointNumber), url },
      discovered,
    };
  }

  private async serveSnapshot(rollup: RollupSetup): Promise<ChainDataSource> {
    this.snapshotDir = await mkdtemp(join(tmpdir(), 'migration-runner-snapshot-'));
    logger.info(`Capturing the frozen chain into ${this.snapshotDir}`);
    const sources = await createCaptureSources(this.nodeRpc!.url, getL1RpcUrl(rollup));
    await captureSnapshot(sources, { dataDir: this.snapshotDir, logger });
    logger.info('Stopping the source node. The snapshot answers every later chain read.');
    await this.stopNode();

    const meta = await verifySnapshot({ dataDir: this.snapshotDir, logger });
    if (!meta) {
      throw new Error(`The snapshot at ${this.snapshotDir} did not verify`);
    }
    const frozenCheckpoint = await [...this.portals.values()][0].portal.getFreezeCheckpointNumber();
    if (BigInt(meta.pinnedCheckpointNumber) !== BigInt(frozenCheckpoint)) {
      throw new Error(
        `The snapshot pins checkpoint ${meta.pinnedCheckpointNumber}, but the portals froze at checkpoint ` +
          `${frozenCheckpoint}`,
      );
    }
    this.snapshotReader = await SnapshotReader.open({ dataDir: this.snapshotDir, logger });
    this.snapshotServer = await startSnapshotServer(this.snapshotReader);
    return createSnapshotClient(this.snapshotServer.url);
  }

  async buildRecovery({
    id,
    recipient,
    relayerTip,
    tipRecipient,
    executorCall: requested,
  }: Params<'buildRecovery'>): Promise<Result<'buildRecovery'>> {
    const rollup = this.requireRollup();
    if (!this.chain) {
      throw new Error('Capture the frozen chain before building a recovery');
    }
    const scenario = this.scenarios.get(id);
    if (!scenario) {
      throw new Error(`The source has no seeded scenario ${id}`);
    }
    if (scenario.outsideOwner) {
      throw new Error(
        `Scenario ${id} belongs to the outside owner ${scenario.owner}. The runner holds no keys for that owner, so ` +
          `only the owner's wallet can recover it.`,
      );
    }
    const { portal } = scenario;
    if (requested && scenario.recovery === 'withdrawal') {
      throw new Error(
        `Scenario ${id} is a withdrawal. Its initiation committed to its executor, so it takes no executorCall.`,
      );
    }
    const executorCall: ExecutorCall = requested
      ? {
          executor: EthAddress.fromString(requested.executor),
          userPayload: Buffer.from(requested.userPayload.slice(2), 'hex'),
          relayerPayload: encodeExecutorRelayerPayload({ tipRecipient: EthAddress.fromString(tipRecipient) }),
        }
      : buildPlainExecutorCall({
          executor: portal.plainWithdrawalExecutor.address,
          recipient: EthAddress.fromString(recipient!),
          relayerTip: BigInt(relayerTip!),
          tipRecipient: EthAddress.fromString(tipRecipient),
        });
    const ctx = {
      portal: portal.portal,
      chain: this.chain,
      signer: portal.signer,
      l2Token: portal.contract.address,
      l1ToL2Messages: portalInboxMessageLog(portal.portal),
    };
    const operation = (calldata: Hex) => ({
      target: lower(portal.portal.address.toString()),
      payoutToken: lower(portal.token.address),
      calldata: lower(calldata),
    });
    const calldatas: Hex[] = [];
    switch (scenario.recovery) {
      case 'frozen-notes': {
        const notes = scenario.notes ?? [];
        if (notes.length === 0) {
          throw new Error(`Scenario ${id} has no discovered frozen notes`);
        }
        const owner = rollup.passkeyAccount(scenario.owner);
        const migrationSignature = await signMigrationOf(owner, executorCall);
        for (let i = 0; i < notes.length; i += MAX_FROZEN_NOTES_PER_REFUND) {
          calldatas.push(
            await buildRefundFrozenNotesCalldata(ctx, {
              executorCall,
              notesToRefund: notes.slice(i, i + MAX_FROZEN_NOTES_PER_REFUND),
              owner,
              resolveSpendMetadata: portal.resolveSpendMetadata,
              migrationSignature,
            }),
          );
        }
        break;
      }
      case 'frozen-deposit': {
        const deposit = scenario.deposit!;
        const recipient = await rollup.refundRecipient(scenario.owner);
        calldatas.push(
          await buildRefundFrozenDepositsCalldata(ctx, {
            executorCall,
            ...recipient,
            deposits: [
              {
                amount: deposit.amount,
                sharedSecretSalt: deposit.sharedSecretSalt,
                messageKey: deposit.messageKey,
                messageLeafIndex: deposit.messageLeafIndex,
              },
            ],
            migrationSignature: await signMigrationOf(recipient.l2Recipient, executorCall),
          }),
        );
        break;
      }
      case 'unprocessed-deposit': {
        const deposit = scenario.deposit!;
        const recipient = await rollup.refundRecipient(scenario.owner);
        calldatas.push(
          await buildRefundUnprocessedDepositCalldata(ctx, {
            executorCall,
            amount: deposit.amount,
            sharedSecretSalt: deposit.sharedSecretSalt,
            ...recipient,
            messageLeafIndex: deposit.messageLeafIndex,
            migrationSignature: await signMigrationOf(recipient.l2Recipient, executorCall),
          }),
        );
        break;
      }
      case 'withdrawal': {
        const withdrawal = scenario.withdrawal!;
        if (
          !withdrawal.recipient.equals(EthAddress.fromString(recipient!)) ||
          withdrawal.relayerTip !== BigInt(relayerTip!)
        ) {
          throw new Error(
            `Scenario ${id} initiated its withdrawal to ${withdrawal.recipient} with tip ${withdrawal.relayerTip}. ` +
              `A finalization cannot change them.`,
          );
        }
        const found = (await this.findWithdrawals()).find(w => w.withdrawal.txHash.equals(withdrawal.txHash!));
        if (!found) {
          throw new Error(`The frozen chain holds no withdrawal of scenario ${id}`);
        }
        const calldata = await buildWithdrawalFinalizationCalldata(ctx, {
          withdrawal: found.withdrawal,
          archiveRoot: await portal.portal.getFreezeArchive(),
          relayerPayload: encodeExecutorRelayerPayload({
            tipRecipient: EthAddress.fromString(tipRecipient),
          }),
        });
        return {
          operations: [operation(calldata)],
          recovery: scenario.recovery,
          amount: String(found.amount),
          executor: lower(found.withdrawal.finalizationData.executor.toString()),
          userPayload: lower(`0x${found.withdrawal.finalizationData.userPayload.toString('hex')}`),
          recipient: lower(found.recipient.toString()),
          relayerTip: String(found.relayerTip),
          tipRecipient: lower(tipRecipient),
        };
      }
    }
    const refunds = calldatas.map(calldata => this.describeRefund(calldata, scenario, executorCall, !requested));
    for (const refund of refunds) {
      if (
        refund.executor !== refunds[0].executor ||
        refund.userPayload !== refunds[0].userPayload ||
        refund.tipRecipient !== refunds[0].tipRecipient
      ) {
        throw new Error(
          `The refunds of scenario ${id} do not agree on the executor, its payload and the tip recipient`,
        );
      }
    }
    return {
      ...refunds[0],
      operations: calldatas.map(operation),
      amount: String(refunds.reduce((sum, refund) => sum + BigInt(refund.amount), 0n)),
    };
  }

  async detectWithdrawals(): Promise<Result<'detectWithdrawals'>> {
    const withdrawals = await this.findWithdrawals();
    return {
      withdrawals: withdrawals.map(w => ({
        portal: w.portal,
        txHash: bytes32(w.withdrawal.txHash),
        amount: String(w.amount),
        recipient: lower(w.recipient.toString()),
        relayerTip: String(w.relayerTip),
        settled: w.finalized,
      })),
    };
  }

  private async findWithdrawals(): Promise<FoundWithdrawal[]> {
    if (!this.chain) {
      throw new Error('Capture the frozen chain before reading its withdrawals');
    }
    const found: FoundWithdrawal[] = [];
    for (const [label, portal] of this.portals) {
      for (const scenario of this.scenarios.values()) {
        if (scenario.portal !== portal) {
          continue;
        }
        for (const withdrawal of scenario.recovered ?? []) {
          const { messageHash } = await verifyWithdrawalInTx(this.chain, portal.portalDomain, withdrawal);
          const withdrawalId = new Buffer32(
            sha256(Buffer.concat([withdrawal.txHash.toBuffer(), messageHash.toBuffer()])),
          );
          const { recipient, relayerTip } = decodePlainWithdrawalPayload(withdrawal.finalizationData.userPayload);
          found.push({
            portal: label,
            withdrawal,
            amount: toOutboxWithdrawal(withdrawal.finalizationData).amount,
            recipient,
            relayerTip,
            finalized: await portal.portal.isWithdrawalSpent(withdrawalId),
          });
        }
      }
    }
    return found;
  }

  async shutdown(): Promise<Result<'shutdown'>> {
    await this.snapshotServer?.stop();
    await this.snapshotReader?.close();
    await this.stopNode();
    if (this.snapshotDir) {
      await rm(this.snapshotDir, { recursive: true, force: true });
    }
    return {};
  }

  private describeRefund(calldata: Hex, scenario: SeededScenario, executorCall: ExecutorCall, plain: boolean) {
    const { functionName, args } = decodeFunctionData({ abi: OxidePortalAbi, data: calldata });
    const expected: Record<RecoveryKind, string> = {
      'frozen-notes': 'refundFrozenNotes',
      'frozen-deposit': 'refundFrozenDeposits',
      'unprocessed-deposit': 'refundUnprocessedDeposit',
      withdrawal: 'withdraw',
    };
    if (functionName !== expected[scenario.recovery]) {
      throw new Error(`Scenario ${scenario.id} built ${functionName}, not ${expected[scenario.recovery]}`);
    }
    const [refund] = args as unknown as [{ executor: Hex; userPayload: Hex; relayerPayload: Hex; amount: bigint }];
    const executor = EthAddress.fromString(refund.executor);
    if (plain && !executor.equals(scenario.portal.plainWithdrawalExecutor.address)) {
      throw new Error(`Scenario ${scenario.id} routes to executor ${executor}, not the plain withdrawal executor`);
    }
    if (!executor.equals(executorCall.executor)) {
      throw new Error(`Scenario ${scenario.id} routes to executor ${executor}, not ${executorCall.executor}`);
    }
    const toBuffer = (hex: Hex) => Buffer.from(hex.slice(2), 'hex');
    if (!toBuffer(refund.userPayload).equals(executorCall.userPayload)) {
      throw new Error(`Scenario ${scenario.id} built a user payload that is not the one it was asked for`);
    }
    const { tipRecipient } = decodeExecutorRelayerPayload(toBuffer(refund.relayerPayload));
    const described = {
      recovery: scenario.recovery,
      amount: String(refund.amount),
      executor: lower(executor.toString()),
      userPayload: lower(refund.userPayload),
      tipRecipient: lower(tipRecipient.toString()),
    };
    if (!plain) {
      return described;
    }
    const { recipient, relayerTip } = decodePlainWithdrawalPayload(toBuffer(refund.userPayload));
    return { ...described, recipient: lower(recipient.toString()), relayerTip: String(relayerTip) };
  }

  private async stopNode(): Promise<void> {
    if (this.nodeRpc) {
      await stopAztecNodeRpcServer(this.nodeRpc);
      this.nodeRpc = undefined;
    }
    if (this.nodeRunning) {
      await this.rollup?.teardown();
      this.nodeRunning = false;
    }
  }

  private requireRollup(): RollupSetup {
    if (!this.rollup) {
      throw new Error('Start the source first');
    }
    return this.rollup;
  }

  private requirePortal(label: string): Portal {
    const portal = this.portals.get(label);
    if (!portal) {
      throw new Error(`The source has no portal ${label}`);
    }
    return portal;
  }
}
