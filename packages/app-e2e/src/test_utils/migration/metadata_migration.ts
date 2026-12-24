import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { L1_DIRECT_WRITE_ACCOUNT_INDEX } from '@aztec-labs/end-to-end/fixtures/fixtures.js';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { RegistryContract } from '@aztec-labs/ethereum/contracts';
import type { ViemClient } from '@aztec-labs/ethereum/types';
import { sha256ToField } from '@aztec-labs/foundation/crypto/sha256';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import { addRollupAsGovernance } from '@oxide/end-to-end/dest/src/test_utils/rollup/make_rollup_non_canonical.js';
import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';

import { type RecordUpdate, type RecordWrite, buildRecordUpdate } from '@obsidion/app-client/record_update.js';
import { NameNotificationTestContract, getNameNotificationTestArtifact } from '@obsidion/contracts';
import {
  MetadataV2ControllerAbi,
  MetadataV2ControllerBytecode,
} from '@obsidion/l1-contracts/abis/MetadataV2Controller.js';
import { MetadataV2RegistryAbi, MetadataV2RegistryBytecode } from '@obsidion/l1-contracts/abis/MetadataV2Registry.js';
import { NamePortalAbi } from '@obsidion/l1-contracts/abis/NamePortal.js';
import { deployAccount, getAuthKeys, signK1UserOpHash } from '@obsidion/l1-contracts/account.js';
import {
  type ResolverOperatorArg,
  type UserRecordArg,
  encodeSetUserRecord,
  encodeUserRecordMetadata,
  getUserRecord,
  hasUserRecord,
  readResolverOperator,
  setResolverOperator,
  setUserRecord,
  userRecordStateHash,
} from '@obsidion/l1-contracts/account_metadata_registry.js';
import { deployAccountMetadataRegistry } from '@obsidion/l1-contracts/deploy/deploy_account_metadata_registry.js';
import { deployForwardingTable } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployNamePortal } from '@obsidion/l1-contracts/deploy/deploy_name_portal.js';
import { deployOxideAccountFactory } from '@obsidion/l1-contracts/deploy/deploy_oxide_account_factory.js';
import { deployRegistrationController } from '@obsidion/l1-contracts/deploy/deploy_registration_controller.js';
import { deployResolverVerifierAndZkTranscriptLib } from '@obsidion/l1-contracts/deploy/deploy_resolver_verifier.js';
import {
  deployDepositSIPAFactory,
  deployRegistrationSIPAFactory,
} from '@obsidion/l1-contracts/deploy/deploy_sipa_factory.js';
import { deploySIPAResolver } from '@obsidion/l1-contracts/deploy/deploy_sipa_resolver.js';
import {
  CANONICAL_ENTRY_POINT_V08,
  getAccountNonce,
  getUserOpHash,
  handleOps,
} from '@obsidion/l1-contracts/entrypoint.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import type { L1Call } from '@obsidion/l1-contracts/l1_call.js';
import {
  claimName,
  readUserAddress,
  signDomainAuth,
  updateAccountMetadataRegistry,
  updateRegistrationController,
  updateResolver,
} from '@obsidion/l1-contracts/name_registry.js';
import { buildR1InstallUserOp } from '@obsidion/l1-contracts/r1_install.js';
import { readMetadataStateHash, setRegistrationFactory } from '@obsidion/l1-contracts/registration_controller.js';
import { RELAY_GAS_LIMITS } from '@obsidion/l1-contracts/relay_gas_limits.js';
import { predictSIPA } from '@obsidion/l1-contracts/sipa_factory.js';
import { computeSharedSecretSalt, deriveRecoveryCommitment } from '@obsidion/resolver-lib/resolution.js';
import { type MetadataDestination, checkRecordUpdate } from '@obsidion/sdk';
import {
  type Address,
  type Hex,
  type PublicClient,
  bytesToHex,
  createPublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getAbiItem,
  getAddress,
  getContract,
  http,
  keccak256,
  toBytes,
  zeroHash,
} from 'viem';
import { type PrivateKeyAccount, generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { expect } from 'vitest';

import { P256_N, hashToScalar, privateR1KeyToPublicKey, webAuthnSign } from '../../utils.js';
import { deployCanonicalEntryPoint } from '../l1/entry_point.js';
import { deploy, getL1PrivateKey } from '../l1/l1.js';
import type { Portal } from '../portal/portal.js';
import { PortalFactory } from '../portal/portal_factory.js';
import { RelayHarness, type RequestedRelay } from '../relay/relay_harness.js';
import {
  CIRCUIT_RESOLVER_PRIVATE_KEY,
  RESOLVER_OPERATOR_PUBLIC_KEY,
  SECONDS_PER_DAY,
  USER_PUBLIC_KEY,
} from '../resolver/name_resolution.js';
import { LightRollupSetup } from '../rollup/light_rollup_setup.js';
import type { AppRollupRoot } from '../rollup/rollup_setup.js';

export const DOMAIN_OWNER = privateKeyToAccount(getL1PrivateKey(L1_DIRECT_WRITE_ACCOUNT_INDEX));
const RESOLVER_URL = 'http://resolver.local.invalid';
/** The gas limit of a record update's relay, as the wallet sets it: the larger of the two measured record writes. */
const RECORD_UPDATE_GAS_LIMIT =
  RELAY_GAS_LIMITS.RECORD_UPDATE_FIRST_WRITE > RELAY_GAS_LIMITS.RECORD_UPDATE_OVERWRITE
    ? RELAY_GAS_LIMITS.RECORD_UPDATE_FIRST_WRITE
    : RELAY_GAS_LIMITS.RECORD_UPDATE_OVERWRITE;
const [, ...V2_METADATA_PARAMETERS] = getAbiItem({ abi: MetadataV2RegistryAbi, name: 'setTaggedRecord' }).inputs;
const logger = getLogger();

export interface MigrationScenario {
  /**
   * The rollup of the source deployment. `new`: a source rollup that is no longer canonical, so the name moves to the
   * destination rollup. `same`: the destination rollup, so only the Oxide deployment changes.
   */
  rollup: 'new' | 'same';
  schema: 'current' | 'v2';
  accountIndex: number;
}

/** A name registered in the source layout, with the record that moves it to the destination. */
export interface NameRecord {
  /** The key the owner account accepts signatures from. */
  bootstrap: PrivateKeyAccount;
  sourceRecipient: AztecAddress;
  recipient: AztecAddress;
  destination: Portal;
  owner: Address;
  nameHash: Hex;
  sourceRegistry: Address;
  sourceRecord: UserRecordArg;
  sourceOperator: ResolverOperatorArg;
  /** The same address as `sourceRegistry` for the current schema. */
  destinationRegistry: Address;
  namePortal: Address;
  controller: Address;
  record: UserRecordArg;
  tag: Hex;
  metadata: Hex;
  /** The destination registry's write of `record`, for a record update by user operation. */
  write: RecordWrite;
  /** The P-256 key of the owner's passkey, if it has one. An account with a passkey accepts only WebAuthn. */
  passkey?: bigint;
}

/** The source deployment that a name's record points at before the migration. */
export interface NameSource {
  /** The user's L2 address in the source deployment. */
  recipient: AztecAddress;
  rollupVersion: bigint;
  /** The L2 address of the source resolver operator. */
  operatorL2Address: AztecAddress;
  portal: Address;
}

/** A tag-only account: a name and a source deployment that holds no funds of the user. */
export type RecordMigrationFixture = NameRecord & { sourceRollup: AppRollupRoot; source: Portal };

type SourceLayout = Pick<
  NameRecord,
  'bootstrap' | 'owner' | 'nameHash' | 'sourceRecipient' | 'sourceRegistry' | 'sourceRecord' | 'sourceOperator'
>;

type DestinationStack = Pick<NameRecord, 'namePortal' | 'destinationRegistry' | 'controller'>;

function encodeDestinationMetadata(schema: MigrationScenario['schema'], record: UserRecordArg, tag: Hex): Hex {
  return schema === 'v2'
    ? encodeAbiParameters(V2_METADATA_PARAMETERS, [record, tag])
    : encodeUserRecordMetadata(record);
}

/** The destination registry's write of `record`: the call that the account makes, and the state hash after it. */
function destinationWrite(schema: MigrationScenario['schema'], owner: Address, record: UserRecordArg, tag: Hex) {
  const data =
    schema === 'v2'
      ? encodeFunctionData({ abi: MetadataV2RegistryAbi, functionName: 'setTaggedRecord', args: [owner, record, tag] })
      : encodeSetUserRecord(owner, record);
  return { data, stateHash: keccak256(encodeDestinationMetadata(schema, record, tag)) };
}

/** The content of the NamePortal message that proves the account of `bootstrap` holds `nameHash`. */
export function nameNotificationContentHash(bootstrap: Address, nameHash: Hex): Fr {
  return sha256ToField([Buffer.from(toBytes(encodePacked(['address', 'bytes32'], [bootstrap, nameHash])))]);
}

function sourceAztecRegistry(sourceSetup: AppRollupRoot): Address {
  return sourceSetup.context.deployL1ContractsValues.l1ContractAddresses.registryAddress.toString() as Address;
}

async function stopSetups(
  setup: AppRollupRoot | undefined,
  sourceSetup: AppRollupRoot,
  relay?: RelayHarness,
): Promise<void> {
  // The relayer reads the destination's node, so it stops first. The source setup owns the shared L1, so it stops last.
  try {
    await relay?.stop();
    await setup?.teardown();
  } finally {
    await sourceSetup.teardown();
  }
}

/**
 * Two rollups on one L1 in the production registry layout: a source rollup that the Aztec Registry no longer
 * points at, and a canonical destination rollup. The NameRegistry comes from the source setup. A same-rollup scenario
 * deploys its source on the destination rollup.
 */
export class MetadataMigrationHarness {
  private resolver?: Promise<Address>;

  private constructor(
    readonly sourceSetup: AppRollupRoot,
    readonly setup: AppRollupRoot,
    readonly publicClient: PublicClient,
    readonly chainId: bigint,
    readonly rollupVersion: bigint,
    readonly nameRegistry: Address,
    readonly sipaFactories: { depositSIPAFactory: Address; registrationSIPAFactory: Address },
    /** The destination table that both factories pin. It has no rows. */
    readonly forwardingTable: Address,
    readonly accountFactory: Address,
    readonly notification: NameNotificationTestContract,
    /** The Aztec Registry that the NamePortal sends through: the one that names the canonical rollup. */
    readonly aztecRegistry: Address,
    /** aztec-relay on the destination rollup, which runs each record update. */
    readonly relay: RelayHarness,
  ) {}

  static async create(): Promise<MetadataMigrationHarness> {
    // Both rollups run on one light world: the source on its first rollup, the destination on its second. Every case
    // has its own account index.
    const sourceSetup = await LightRollupSetup.start({ accounts: { amount: 6 } });
    let setup: LightRollupSetup | undefined;
    let relay: RelayHarness | undefined;
    try {
      setup = await sourceSetup.otherRollup({ accounts: { amount: 6 } });
      expect(setup.context.deployL1ContractsValues.rollupVersion).not.toBe(
        sourceSetup.context.deployL1ContractsValues.rollupVersion,
      );
      expect(setup.rollup.address).not.toBe(sourceSetup.rollup.address);
      expect(setup.context.deployL1ContractsValues.l1ContractAddresses.inboxAddress.toString()).not.toBe(
        sourceSetup.context.deployL1ContractsValues.l1ContractAddresses.inboxAddress.toString(),
      );
      const publicClient = MetadataMigrationHarness.publicClientOf(setup);
      // Production has one Aztec Registry. Governance adds the destination rollup to it, so anyone can freeze a source portal.
      const aztecRegistry = new RegistryContract(
        publicClient as unknown as ViemClient,
        sourceAztecRegistry(sourceSetup),
      );
      expect(await aztecRegistry.getOwner()).toEqual((await aztecRegistry.getGovernanceAddresses()).governanceAddress);
      await addRollupAsGovernance(sourceSetup, EthAddress.fromString(setup.rollup.address));
      expect((await aztecRegistry.getCanonicalAddress()).toString()).toBe(setup.rollup.address.toLowerCase());
      relay = await RelayHarness.start(setup);
      return await MetadataMigrationHarness.deploy(sourceSetup, setup, sourceAztecRegistry(sourceSetup), relay);
    } catch (err) {
      await stopSetups(setup, sourceSetup, relay);
      throw err;
    }
  }

  /**
   * A harness whose destination rollup is `setup`, for a source that runs elsewhere. `relay` is aztec-relay on `setup`.
   */
  static forDestination(
    setup: AppRollupRoot,
    aztecRegistry: Address,
    relay: RelayHarness,
  ): Promise<MetadataMigrationHarness> {
    return MetadataMigrationHarness.deploy(setup, setup, aztecRegistry, relay);
  }

  private static publicClientOf(setup: AppRollupRoot): PublicClient {
    return createPublicClient({
      chain: setup.context.deployL1ContractsValues.l1Client.chain,
      transport: http(getL1RpcUrl(setup)),
      ccipRead: false,
    });
  }

  /** Deploys the name notification contract, the account factory and the SIPA factories. */
  private static async deploy(
    sourceSetup: AppRollupRoot,
    setup: AppRollupRoot,
    aztecRegistry: Address,
    relay: RelayHarness,
  ): Promise<MetadataMigrationHarness> {
    const { accounts, wallet, deployL1ContractsValues } = setup.context;
    const publicClient = MetadataMigrationHarness.publicClientOf(setup);
    const notification = (
      await NameNotificationTestContract.deploy(wallet, await getNameNotificationTestArtifact()).send({
        from: accounts[0],
      })
    ).contract;
    const { l1Client } = deployL1ContractsValues;
    const accountFactory = await deployOxideAccountFactory(l1Client, publicClient);
    // The destination resolver predicts SIPAs of these factories on the destination rollup. No case sweeps one, so
    // their table lists no token.
    const forwardingTable = await deployForwardingTable(l1Client, publicClient, {
      owner: l1Client.account.address,
      rollupVersion: BigInt(deployL1ContractsValues.rollupVersion),
      beneficiary: l1Client.account.address,
      rows: [],
    });
    const nameRegistry = sourceSetup.nameRegistry.toString() as Address;
    // No case sweeps a registration SIPA, so the factory's NamePortal is not the one that a destination notifies.
    const namePortal = await deployNamePortal(l1Client, publicClient, nameRegistry, aztecRegistry, accountFactory);
    const sipaFactories = {
      depositSIPAFactory: await deployDepositSIPAFactory(l1Client, publicClient, forwardingTable),
      registrationSIPAFactory: await deployRegistrationSIPAFactory(l1Client, publicClient, {
        accountFactory,
        nameRegistry,
        namePortal,
        forwardingTable,
      }),
    };
    // A passkey install and a record update run through the canonical EntryPoint. The rollups share one L1.
    const entryPointCode = await publicClient.getCode({ address: CANONICAL_ENTRY_POINT_V08 });
    if (!entryPointCode || entryPointCode === '0x') {
      await deployCanonicalEntryPoint(deployL1ContractsValues.l1Client, publicClient);
    }
    return new MetadataMigrationHarness(
      sourceSetup,
      setup,
      publicClient,
      BigInt(deployL1ContractsValues.l1Client.chain.id),
      BigInt(deployL1ContractsValues.rollupVersion),
      nameRegistry,
      sipaFactories,
      forwardingTable,
      accountFactory,
      notification,
      aztecRegistry,
      relay,
    );
  }

  /** Stops the relayer and both setups. */
  teardown(): Promise<void> {
    return stopSetups(this.setup, this.sourceSetup, this.relay);
  }

  /**
   * A tag-only account: registers a name in the source layout with no funds of the user, and deploys the destination
   * controller stack. The owner gets a passkey, so only a WebAuthn signature moves its record.
   */
  async prepareRecordMigration(scenario: MigrationScenario): Promise<RecordMigrationFixture> {
    const { sourceRollup, source, args } = await this.deployMigrationPortals(scenario);
    logger.info(`Starting ${scenario.schema} record update on the ${scenario.rollup} rollup with no funds`);
    const record = await this.prepareNameRecord({ ...args, passkey: true });
    expectSameRollupKeepsAddress(scenario.rollup, record);
    return { sourceRollup, source, ...record };
  }

  /** The source portal of a new token, a destination portal of that token, and the name's source. */
  private async deployMigrationPortals({ rollup, schema, accountIndex }: MigrationScenario) {
    const sourceRollup = rollup === 'same' ? this.setup : this.sourceSetup;
    const source = await new PortalFactory(sourceRollup).deployPortal({ mintAmount: 0n });
    const destination = await new PortalFactory(this.setup).deployPortal({ token: source.token });
    const args = {
      schema,
      accountIndex,
      source: {
        recipient: sourceRollup.context.accounts[accountIndex],
        rollupVersion: BigInt(sourceRollup.context.deployL1ContractsValues.rollupVersion),
        operatorL2Address: sourceRollup.context.accounts[0],
        portal: source.portal.address.toChecksumString() as Address,
      },
      token: source.token.address,
      destination,
      recipient: this.setup.context.accounts[accountIndex],
    };
    return { sourceRollup, source, destination, args };
  }

  /**
   * Registers a name whose record points at `source`, deploys the destination controller stack, and builds the record
   * that moves the name to `recipient` on `destination`. With `passkey`, the owner gets a passkey.
   */
  async prepareNameRecord(args: NameRecordArgs & { passkey?: boolean }): Promise<NameRecord> {
    const { schema, accountIndex, source, token, destination, recipient } = args;
    const sourceLayout = await this.deploySourceLayout({ schema, accountIndex }, source);
    const stack = await this.deployDestinationStack(schema, sourceLayout, token);

    const record: UserRecordArg = {
      ...sourceLayout.sourceRecord,
      l2Address: recipient.toString() as Hex,
      rollupVersion: this.rollupVersion,
      publicKey: USER_PUBLIC_KEY.toCoordinates(),
    };
    const tag = keccak256(toBytes(`destination-${accountIndex}`));
    const metadata = encodeDestinationMetadata(schema, record, tag);
    expect(await hasUserRecord(this.publicClient, stack.destinationRegistry, sourceLayout.owner)).toBe(
      schema === 'current',
    );
    expect(await readMetadataStateHash(this.publicClient, stack.controller, sourceLayout.owner)).toBe(
      schema === 'current' ? userRecordStateHash(sourceLayout.sourceRecord) : zeroHash,
    );
    const write = destinationWrite(schema, sourceLayout.owner, record, tag);
    expect(write.stateHash).toBe(keccak256(metadata));
    const passkey = args.passkey ? await this.installPasskey(sourceLayout) : undefined;
    return { recipient, destination, record, tag, metadata, write, passkey, ...sourceLayout, ...stack };
  }

  /** Installs a passkey on the owner, signed by its bootstrap key. Then the owner accepts only WebAuthn. */
  private async installPasskey({ owner, bootstrap, nameHash }: Pick<NameRecord, 'owner' | 'bootstrap' | 'nameHash'>) {
    const { l1Client } = this.setup.context.deployL1ContractsValues;
    const passkey = hashToScalar(`passkey:${nameHash}`, P256_N);
    const nonce = await getAccountNonce(this.publicClient, CANONICAL_ENTRY_POINT_V08, owner);
    const install = buildR1InstallUserOp(owner, nonce, [{ key: privateR1KeyToPublicKey(passkey), metadata: '0x' }]);
    install.signature = await signK1UserOpHash(
      bootstrap,
      await getUserOpHash(this.publicClient, CANONICAL_ENTRY_POINT_V08, install),
    );
    await handleOps(l1Client, this.publicClient, CANONICAL_ENTRY_POINT_V08, [install], l1Client.account.address, {
      waitForReceipt: true,
    });
    expect(await getAuthKeys(this.publicClient, owner)).toHaveLength(1);
    return passkey;
  }

  /**
   * The wallet's record update of `fixture`, before the signature. `record` and `write` replace the fixture's, for
   * an update that must fail.
   */
  recordUpdate(fixture: NameRecord, change?: { record: UserRecordArg; write: RecordWrite }): Promise<RecordUpdate> {
    return buildRecordUpdate(this.publicClient, {
      owner: fixture.owner,
      metadataRegistry: fixture.destinationRegistry,
      namePortal: fixture.namePortal,
      namePortalRecipient: this.notification.address,
      rollupVersion: this.rollupVersion,
      record: change?.record ?? fixture.record,
      write: change?.write ?? fixture.write,
      passkey: privateR1KeyToPublicKey(passkeyOf(fixture)),
    });
  }

  /** The passkey's WebAuthn assertion of `update`. */
  signRecordUpdate(fixture: NameRecord, update: RecordUpdate) {
    return webAuthnSign(passkeyOf(fixture), update.userOpHash);
  }

  /**
   * The wallet's check before it asks for a relay of `update`: the record and the nonce are as signed, and the signed
   * update runs. Returns the EntryPoint's `handleOps` call that a relayer runs.
   */
  async recordUpdateCall(fixture: NameRecord, update: RecordUpdate): Promise<L1Call> {
    const { call } = await checkRecordUpdate(this.publicClient, this.destinationOf(fixture), {
      update,
      expectedStateHash: await readMetadataStateHash(this.publicClient, fixture.controller, fixture.owner),
      assertion: this.signRecordUpdate(fixture, update),
    });
    return call;
  }

  /** The recipient asks for `call` on the RelayLedger, with the gas limit of a record update. */
  requestRecordUpdate(fixture: Pick<NameRecord, 'recipient'>, call: L1Call): Promise<RequestedRelay> {
    return this.relay.request(fixture.recipient, call, { gasLimit: RECORD_UPDATE_GAS_LIMIT });
  }

  /** The wallet's steps: builds, signs and checks the record update of `fixture`, and asks for its relay. */
  async sendRecordUpdate(fixture: NameRecord) {
    const update = await this.recordUpdate(fixture);
    const requested = await this.requestRecordUpdate(fixture, await this.recordUpdateCall(fixture, update));
    return { update, ...requested };
  }

  /** The destination deployment that the record of `fixture` moves to, as the wallet's manifest names it. */
  private destinationOf(fixture: NameRecord): MetadataDestination {
    return {
      chainId: this.chainId,
      rollupVersion: this.rollupVersion,
      nameRegistry: this.nameRegistry,
      metadataRegistry: fixture.destinationRegistry,
      controller: fixture.controller,
      generation: { ...this.sipaFactories, forwardingTable: this.forwardingTable },
      forwardingTable: this.forwardingTable,
      portal: fixture.destination.portal.address.toString() as Address,
      namePortal: fixture.namePortal,
      token: fixture.destination.token.address,
    };
  }

  /** Logs the validation and execution gas of the record update in `txHash`, from a call trace. */
  async logRecordUpdateGas(txHash: Hex, update: RecordUpdate, label: string): Promise<void> {
    const trace = (await this.publicClient.request({
      method: 'debug_traceTransaction' as never,
      params: [txHash, { tracer: 'callTracer' }] as never,
    })) as CallFrame;
    const owner = update.owner.toLowerCase();
    const calls = flattenCalls(trace).filter(call => call.to?.toLowerCase() === owner);
    const gasOf = (selector: Hex) =>
      calls.filter(call => call.input.startsWith(selector)).map(call => BigInt(call.gasUsed));
    logger.info(
      `record-update-gas ${label} validation=${gasOf(VALIDATE_USER_OP_SELECTOR)} ` +
        `execution=${gasOf(update.userOp.callData.slice(0, 10) as Hex)} tx=${txHash}`,
    );
  }

  /** The NamePortal notifications for the fixture's owner. */
  nameNotifications(fixture: Pick<NameRecord, 'namePortal' | 'owner'>) {
    return getContract({
      address: fixture.namePortal,
      abi: NamePortalAbi,
      client: this.publicClient,
    }).getEvents.NameNotified({ user: fixture.owner }, { fromBlock: 0n });
  }

  /** The SIPA resolver of the NameRegistry. The first call deploys it. */
  destinationResolver(): Promise<Address> {
    this.resolver ??= this.deployDestinationResolver();
    return this.resolver;
  }

  /** Deploys the SIPA resolver with its verifier, and makes it the NameRegistry resolver. */
  private async deployDestinationResolver(): Promise<Address> {
    const { l1Client } = this.setup.context.deployL1ContractsValues;
    const { verifier } = await deployResolverVerifierAndZkTranscriptLib(l1Client, this.publicClient);
    const resolver = await deploySIPAResolver(
      l1Client,
      this.publicClient,
      this.nameRegistry,
      this.sipaFactories.depositSIPAFactory,
      verifier,
    );
    await updateResolver(l1Client, this.publicClient, this.nameRegistry, resolver);
    return resolver;
  }

  /** The recipient commitment and the deposit SIPA that today's resolution for `nonce` must return. */
  async expectedResolution(fixture: Pick<NameRecord, 'recipient' | 'owner'>, nonce: number) {
    const { recipient, owner } = fixture;
    const day = Number((await this.publicClient.getBlock()).timestamp / SECONDS_PER_DAY);
    const salt = computeSharedSecretSalt(USER_PUBLIC_KEY, CIRCUIT_RESOLVER_PRIVATE_KEY, day, nonce);
    const commitment = bytesToHex((await computeRecipientCommitment(salt, recipient)).toBuffer());
    const predicted = await predictSIPA(this.publicClient, this.sipaFactories.depositSIPAFactory, {
      intentHash: keccak256(encodeDepositIntentData(commitment)),
      recoveryCommitment: deriveRecoveryCommitment(salt, EthAddress.fromString(owner)).toString() as Hex,
      resweepable: true,
    });
    return { day, commitment, predicted };
  }

  /** The production layout before the migration: an owner account whose name has a record in the source registry. */
  private async deploySourceLayout(
    scenario: Pick<MigrationScenario, 'schema' | 'accountIndex'>,
    source: NameSource,
  ): Promise<SourceLayout> {
    const { schema, accountIndex } = scenario;
    const { l1Client } = this.setup.context.deployL1ContractsValues;
    const sourceRecipient = source.recipient;
    const bootstrap = privateKeyToAccount(generatePrivateKey());
    const { account: owner } = await deployAccount(
      l1Client,
      this.publicClient,
      this.accountFactory,
      bootstrap.address,
      {
        waitForReceipt: true,
      },
    );
    const sourceRegistry = await deployAccountMetadataRegistry(l1Client, this.publicClient, this.nameRegistry);
    const nameHash = keccak256(toBytes(`migration-${schema}-${accountIndex}.oxide.eth`));
    const deadline = (await this.publicClient.getBlock()).timestamp + 3600n;
    const nonce = BigInt(accountIndex);

    await updateAccountMetadataRegistry(l1Client, this.publicClient, this.nameRegistry, sourceRegistry);
    await this.claimNameAsDomainOwner(owner, nameHash, { nonce, deadline });
    const sourceRecord: UserRecordArg = {
      l2Address: sourceRecipient.toString() as Hex,
      rollupVersion: source.rollupVersion,
      publicKey: RESOLVER_OPERATOR_PUBLIC_KEY.toCoordinates(),
      resolverOperator: DOMAIN_OWNER.address,
    };
    await setUserRecord(l1Client, this.publicClient, sourceRegistry, owner, sourceRecord);
    const sourceOperator: ResolverOperatorArg = {
      publicKey: RESOLVER_OPERATOR_PUBLIC_KEY.toCoordinates(),
      l2Address: source.operatorL2Address.toString() as Hex,
      url: RESOLVER_URL,
      // The resolver does not read this field, but the registry needs a nonzero value.
      oxidePortal: getAddress(source.portal),
    };
    await setResolverOperator(l1Client, this.publicClient, sourceRegistry, sourceOperator);
    expect(await getUserRecord(this.publicClient, sourceRegistry, owner)).toEqual(sourceRecord);
    expect(await readUserAddress(this.publicClient, this.nameRegistry, nameHash)).toBe(owner);
    return { bootstrap, owner, nameHash, sourceRecipient, sourceRegistry, sourceRecord, sourceOperator };
  }

  /** Blesses the domain owner as the registration controller and claims `nameHash` for `owner` with its signature. */
  private async claimNameAsDomainOwner(
    owner: Address,
    nameHash: Hex,
    { nonce, deadline }: { nonce: bigint; deadline: bigint },
  ): Promise<void> {
    const { l1Client } = this.setup.context.deployL1ContractsValues;
    await updateRegistrationController(l1Client, this.publicClient, this.nameRegistry, DOMAIN_OWNER.address);
    const domainAuth = await signDomainAuth(DOMAIN_OWNER, {
      chainId: this.chainId,
      nameRegistry: this.nameRegistry,
      nameHash,
      userAddress: owner,
      nonce,
      deadline,
    });
    await claimName(l1Client, this.publicClient, this.nameRegistry, nameHash, owner, domainAuth);
  }

  /** The controller and the resolver operator that the destination rollup settles through. */
  private async deployDestinationStack(
    schema: MigrationScenario['schema'],
    sourceLayout: SourceLayout,
    token: Address,
  ): Promise<DestinationStack> {
    const { accounts, deployL1ContractsValues } = this.setup.context;
    const { l1Client } = deployL1ContractsValues;
    const { sourceRegistry, sourceRecord, sourceOperator } = sourceLayout;
    const namePortal = await deployNamePortal(
      l1Client,
      this.publicClient,
      this.nameRegistry,
      this.aztecRegistry,
      this.accountFactory,
    );
    const { destinationRegistry, controller } = await this.deployMetadataController(schema, token, sourceRegistry);
    const operator: ResolverOperatorArg = {
      ...sourceOperator,
      l2Address: accounts[0].toString() as Hex,
      oxidePortal: getAddress(this.forwardingTable),
    };
    await setResolverOperator(l1Client, this.publicClient, destinationRegistry, operator);
    expect(await readResolverOperator(this.publicClient, destinationRegistry, sourceRecord.resolverOperator)).toEqual(
      operator,
    );
    expect(await readResolverOperator(this.publicClient, sourceRegistry, sourceRecord.resolverOperator)).toEqual(
      schema === 'v2' ? sourceOperator : operator,
    );
    return { namePortal, destinationRegistry, controller };
  }

  /** Deploys and blesses the destination controller. The v2 schema also moves the NameRegistry to a new registry. */
  private async deployMetadataController(
    schema: MigrationScenario['schema'],
    token: Address,
    sourceRegistry: Address,
  ): Promise<{ destinationRegistry: Address; controller: Address }> {
    const { l1Client } = this.setup.context.deployL1ContractsValues;
    const controllerArgs = [this.nameRegistry, token, 0n, 0n] as const;
    // The current schema keeps the registry in place, so the migration overwrites the source record.
    let destinationRegistry = sourceRegistry;
    let controller: Address;
    if (schema === 'v2') {
      destinationRegistry = await deploy(l1Client, MetadataV2RegistryAbi, MetadataV2RegistryBytecode, [
        this.nameRegistry,
      ]);
      await updateAccountMetadataRegistry(l1Client, this.publicClient, this.nameRegistry, destinationRegistry);
      controller = await deploy(l1Client, MetadataV2ControllerAbi, MetadataV2ControllerBytecode, [...controllerArgs]);
    } else {
      controller = await deployRegistrationController(l1Client, this.publicClient, ...controllerArgs);
    }
    await setRegistrationFactory(
      l1Client,
      this.publicClient,
      controller,
      this.sipaFactories.registrationSIPAFactory,
      true,
    );
    await updateRegistrationController(l1Client, this.publicClient, this.nameRegistry, controller);
    return { destinationRegistry, controller };
  }
}

/** The arguments of a name record: its source, the destination, and the L2 recipient. */
interface NameRecordArgs {
  schema: MigrationScenario['schema'];
  accountIndex: number;
  source: NameSource;
  token: Address;
  destination: Portal;
  recipient: AztecAddress;
}

/** A same-rollup migration changes only the deployment, so the account keeps its L2 address and rollup version. */
function expectSameRollupKeepsAddress(
  rollup: MigrationScenario['rollup'],
  name: Pick<NameRecord, 'record' | 'sourceRecord'>,
) {
  if (rollup === 'same') {
    expect(name.record.l2Address).toBe(name.sourceRecord.l2Address);
    expect(name.record.rollupVersion).toBe(name.sourceRecord.rollupVersion);
  }
}

function passkeyOf(fixture: Pick<NameRecord, 'passkey' | 'owner'>): bigint {
  if (fixture.passkey === undefined) {
    throw new Error(`The account ${fixture.owner} has no passkey`);
  }
  return fixture.passkey;
}

/** A frame of a `callTracer` trace. */
interface CallFrame {
  to?: string;
  input: Hex;
  gasUsed: Hex;
  calls?: CallFrame[];
}

function flattenCalls(frame: CallFrame): CallFrame[] {
  return [frame, ...(frame.calls ?? []).flatMap(flattenCalls)];
}

/** The selector of `validateUserOp`, which the EntryPoint calls on the account to check the signature. */
const VALIDATE_USER_OP_SELECTOR: Hex = '0x19822f7c';
