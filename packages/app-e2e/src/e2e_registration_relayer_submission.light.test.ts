import { BatchCall } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { L1_DIRECT_WRITE_ACCOUNT_INDEX } from '@aztec-labs/end-to-end/fixtures/fixtures.js';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { MULTI_CALL_3_ADDRESS, deployMulticall3 } from '@aztec-labs/ethereum/contracts';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';

import { broadcastL1Operation } from '@obsidion/app-client/broadcaster.js';
import { fetchSipaEvents, notifySipaRecipient } from '@obsidion/app-client/sipa_events.js';
import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import {
  RESOLVER_SLOTS,
  type ResolverDeployment,
  createResolverWindow,
  deriveBootstrapKey,
  deriveResolverSharedSecret,
  deriveResolverSharedSecretCommitment,
  deriveSelfSipaKey,
  resolverPaymentFields,
} from '@obsidion/front-core/headless';
import { ErrorsAbi } from '@obsidion/l1-contracts/abis/Errors.js';
import { ForwardingTableAbi } from '@obsidion/l1-contracts/abis/ForwardingTable.js';
import { ISIPAFactoryAbi } from '@obsidion/l1-contracts/abis/ISIPAFactory.js';
import { SIPAAbi } from '@obsidion/l1-contracts/abis/SIPA.js';
import { getAuthKeys, getBootstrapOwner } from '@obsidion/l1-contracts/account.js';
import { getUserRecord } from '@obsidion/l1-contracts/account_metadata_registry.js';
import { deployDepositSubsidy, defaultSweepGasCeilings } from '@obsidion/l1-contracts/deploy/deploy_deposit_subsidy.js';
import { DEPOSIT_SWEEP_FEE, REGISTRATION_SWEEP_FEE } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';
import { deployRegistrationController } from '@obsidion/l1-contracts/deploy/deploy_registration_controller.js';
import { deployResolverVerifierAndZkTranscriptLib } from '@obsidion/l1-contracts/deploy/deploy_resolver_verifier.js';
import { deploySIPAResolver } from '@obsidion/l1-contracts/deploy/deploy_sipa_resolver.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import {
  L1OperationCondition,
  computeL1OperationId,
  encodeL1OperationCalldata,
} from '@obsidion/l1-contracts/l1_operation_calldata.js';
import {
  readAccountMetadataRegistry,
  readNameOf,
  readUserAddress,
  updateRegistrationController,
  updateResolver,
} from '@obsidion/l1-contracts/name_registry.js';
import { R1_INSTALL_GAS, readR1InstallGas } from '@obsidion/l1-contracts/r1_install.js';
import { setRegistrationFactory } from '@obsidion/l1-contracts/registration_controller.js';
import { type OperatorKeyPair, generateOperatorKeyPair } from '@obsidion/l1-contracts/resolver_shared_secret.js';
import { readResolverOperatorHistory } from '@obsidion/l1-contracts/resolver_operator_history.js';
import { readLatestResolverSharedSecretHandover } from '@obsidion/l1-contracts/resolver_shared_secret_events.js';
import { getSipaSweeps } from '@obsidion/l1-contracts/sipa.js';
import { readSIPAImplementation } from '@obsidion/l1-contracts/sipa_factory.js';
import { deriveRecoveryCommitment } from '@obsidion/l1-contracts/sipa_recovery_commitment.js';
import { callResolve } from '@obsidion/l1-contracts/sipa_resolver.js';
import { buildSipaSweepOperation } from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import { DEFAULT_FLASHBOTS_BLOCK_RANGE, type PendingL1Operation } from '@obsidion/oxide-relayer/index.js';
import { type RunningGatewayService, runGateway } from '@obsidion/resolver-service/index.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type Address,
  type Hex,
  type PublicClient,
  createPublicClient,
  decodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hexToBytes,
  http,
  parseAbiParameters,
  toHex,
  zeroAddress,
} from 'viem';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { packetToBytes } from 'viem/ens';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildDepositSweepOperation } from './test_utils/deposit/deposit_l1.js';
import {
  DomainNonces,
  type RegistrationFixture,
  prepareRegistrationSipa,
} from './test_utils/deposit/identity_sweeps.js';
import { deployDepositPeriphery } from './test_utils/deposit_periphery.js';
import { deployCanonicalEntryPoint } from './test_utils/l1/entry_point.js';
import { FLOOR_CLEARING_ETH_USD, setEthUsdPrice } from './test_utils/l1/gas.js';
import { expectContractCode, expectNoContractCode, getL1PrivateKey, waitForL1 } from './test_utils/l1/l1.js';
import type { Portal } from './test_utils/portal/portal.js';
import { PortalFactory } from './test_utils/portal/portal_factory.js';
import { RelayerHarness, relayerDeploymentFor } from './test_utils/relayer_harness.js';
import { ADDR_RESOLVER_ABI, SECONDS_PER_DAY } from './test_utils/resolver/name_resolution.js';
import { LightRollupSetup } from './test_utils/rollup/light_rollup_setup.js';

const TIMEOUT = 600_000;
const TOKEN_MINT_AMOUNT = 10n ** 21n;
/// Clears `REGISTRATION_MIN + REGISTRATION_FEE`.
const REGISTRATION_DEPOSIT = 100n * 10n ** 18n;
const REGISTRATION_MIN = 95n * 10n ** 17n;
/// The whole fee a registration is charged, the schedule every deployment env carries: the registration
/// implementation's `REGISTRATION_SWEEP_FEE` (0.5) to the relayer, the remaining 4.5 to the funder.
const REGISTRATION_FEE = 5n * 10n ** 18n;
const REGISTRATION_FUNDER_CUT = REGISTRATION_FEE - REGISTRATION_SWEEP_FEE;
/// The forwarding table's beneficiary, which takes every registration fee; a plain EOA stands in for the FPC funder.
const FEE_BENEFICIARY = '0x00000000000000000000000000000000000d8190' as Address;
const RELAYER_PRIVATE_KEY_ENV_VAR = 'OXIDE_E2E_REGISTRATION_RELAYER_PRIVATE_KEY';
/// What a payer sends to the address that the name resolves to.
const PAYMENT = 10n * 10n ** 18n;

/// `SIPA.sweep` plus the periphery's error library, so a reverting simulation names the error it reverted with.
const SWEEP_ABI = [...SIPAAbi, ...ErrorsAbi] as const;

/**
 * The registration-by-deposit flow end to end over the real relayer, and a payment to the registered name: the resolver
 * gateway opens the account's sealed resolver shared secret, and the wallet finds and sweeps the payment from the same shared secret.
 */
describe('e2e_registration_relayer_submission', () => {
  const logger = getLogger();
  const relayerPrivateKey = getL1PrivateKey(9);
  // The rollup root makes the direct-write account the registry owner and the domain owner, so its key signs the
  // NameClaim every registration consumes.
  const domainOwner = privateKeyToAccount(getL1PrivateKey(L1_DIRECT_WRITE_ACCOUNT_INDEX));

  let rollupSetup: LightRollupSetup;
  let portal: Portal;
  let publicClient: PublicClient;
  let broadcaster: BroadcasterContract;
  let relayer: RelayerHarness;
  let accountFactory: Address;
  let registrationController: Address;
  let nameRegistry: Address;
  let accountMetadataRegistry: Address;
  let registrationSIPAFactory: Address;
  let depositSubsidy: EthAddress;
  let operationExecutor: EthAddress;
  let resolverOperator: EthAddress;
  /** The resolver operator's MLKEM1024-P384 key pair. Its entry publishes the public key. */
  let operatorKey: OperatorKeyPair;
  let depositSIPAImplementation: EthAddress;
  /** The resolver module on the real resolution verifier, which the NameRegistry names and the gateway answers for. */
  let sipaResolver: Address;
  let gateway: RunningGatewayService;
  let readL1RpcUrl: string;
  let recoveryCommitment: Fr;
  let rollupVersion: bigint;
  const domainNonces = new DomainNonces();

  vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

  beforeAll(async () => {
    rollupSetup = await LightRollupSetup.start();
    const { accounts, deployL1ContractsValues, wallet } = rollupSetup.context;
    const l1Client = deployL1ContractsValues.l1Client;
    rollupVersion = BigInt(deployL1ContractsValues.rollupVersion);
    recoveryCommitment = deriveRecoveryCommitment(Fr.random(), EthAddress.random());
    expect(domainOwner.address).toBe(l1Client.account.address);
    readL1RpcUrl = getL1RpcUrl(rollupSetup);
    publicClient = createPublicClient({ chain: l1Client.chain, transport: http(readL1RpcUrl), ccipRead: false });

    await deployMulticall3(l1Client, logger);
    await expectContractCode(l1Client, MULTI_CALL_3_ADDRESS as Address);
    // The sweep installs the owner's r1 key through the EntryPoint `OxideAccount` pins.
    await deployCanonicalEntryPoint(l1Client, publicClient);

    portal = await new PortalFactory(rollupSetup).deployPortal({ mintAmount: TOKEN_MINT_AMOUNT });
    broadcaster = (await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({ from: accounts[0] }))
      .contract;

    nameRegistry = rollupSetup.nameRegistry.toString() as Address;
    registrationSIPAFactory = rollupSetup.registrationSIPAFactory.toString() as Address;
    accountMetadataRegistry = await readAccountMetadataRegistry(publicClient, nameRegistry);

    // Names resolve through a resolver module that verifies the gateway's proofs with the real resolution verifier.
    const { verifier } = await deployResolverVerifierAndZkTranscriptLib(l1Client, publicClient);
    sipaResolver = await deploySIPAResolver(
      l1Client,
      publicClient,
      nameRegistry,
      rollupSetup.depositSIPAFactory.toString() as Address,
      verifier,
    );
    await updateResolver(l1Client, publicClient, nameRegistry, sipaResolver);

    // The deployer is the resolver operator. Its gateway holds the operator's private key and opens each account's
    // handover with it.
    operatorKey = await generateOperatorKeyPair();
    gateway = await runGateway({
      mode: 'local',
      operatorPrivateKey: operatorKey.privateKey,
      operatorAddress: EthAddress.fromString(l1Client.account.address),
      nameRegistryAddress: rollupSetup.nameRegistry,
      resolverAddress: EthAddress.fromString(sipaResolver),
      l1RpcUrl: readL1RpcUrl,
      depositTokens: [EthAddress.fromString(portal.token.address)],
      httpHost: '127.0.0.1',
      httpPort: 0,
      proxyKind: 'none',
      dataDir: await mkdtemp(join(tmpdir(), 'resolver-gateway-')),
      requestsPerHour: 100,
      // One gateway runs, so its rate limiter and its handover cache stay in its process.
      redisUrl: 'memory:',
    });

    // The factories' table lists this suite's portal for the deposit and the registration factory. A SIPA of either
    // factory sweeps through it.
    const periphery = await deployDepositPeriphery(l1Client, {
      nameRegistry: rollupSetup.nameRegistry,
      depositSIPAFactory: rollupSetup.depositSIPAFactory,
      registrationSIPAFactory: rollupSetup.registrationSIPAFactory,
      forwardingTable: rollupSetup.forwardingTable,
      portal: portal.portal.address,
      token: portal.token.address,
      resolverUrl: `http://127.0.0.1:${gateway.gateway.port}/{sender}/{data}.json`,
      operatorPublicKey: operatorKey.publicKey,
    });
    resolverOperator = periphery.resolverOperator;
    depositSIPAImplementation = periphery.depositSIPAImplementation;
    await waitForL1(
      l1Client,
      await l1Client.writeContract({
        address: rollupSetup.forwardingTable.toString() as Address,
        abi: ForwardingTableAbi,
        functionName: 'setBeneficiary',
        args: [FEE_BENEFICIARY],
      }),
    );

    // The registration factory registers accounts of the stack's account factory.
    accountFactory = rollupSetup.accountFactory.toString() as Address;
    // The registration policy: the portal underlying is the fee token, so a registration deposit flows through the
    // same portal a plain deposit does.
    registrationController = await deployRegistrationController(
      l1Client,
      publicClient,
      nameRegistry,
      portal.token.address,
      REGISTRATION_MIN,
      REGISTRATION_FEE,
    );
    await setRegistrationFactory(l1Client, publicClient, registrationController, registrationSIPAFactory, true);
    await updateRegistrationController(l1Client, publicClient, nameRegistry, registrationController);

    operationExecutor = await deployOperationExecutor(l1Client);
    depositSubsidy = await deployDepositSubsidy(
      l1Client,
      EthAddress.fromString(l1Client.account.address),
      portal.portal.address,
      operationExecutor,
      rollupSetup.priceFeed,
      defaultSweepGasCeilings(rollupSetup.sipaFactories),
    );

    // The relayer's cut of the production registration fee clears its floor at this price.
    await setEthUsdPrice(rollupSetup, FLOOR_CLEARING_ETH_USD);
    relayer = await RelayerHarness.start({
      rollupSetup,
      tempDirPrefix: 'oxide-registration-e2e-',
      relayerPrivateKey,
      teeSigner: portal.signer,
      deployment: relayerDeploymentFor(portal, rollupSetup, {
        accountMetadataRegistry,
        broadcaster: broadcaster.address.toString(),
        depositSubsidy: depositSubsidy.toString(),
        operationExecutor: operationExecutor.toString(),
      }),
      config: {
        readL1RpcUrl,
        flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
        modes: ['l1-operations'],
        signer: { backend: 'env', privateKeyEnvVar: RELAYER_PRIVATE_KEY_ENV_VAR },
        disableSubmission: false,
        // The production profit policy: the relayer's cut of the registration fee has to cover its gas.
        allowUnprofitable: false,
        l1OperationsPollIntervalMs: 2_000,
        l1OperationsSubmission: { retryBackoffMs: 0, maxPendingAgeMs: 48 * 60 * 60_000 },
      },
    });
  }, TIMEOUT);

  afterAll(async () => {
    await relayer?.stop();
    await gateway?.stop();
    await rollupSetup?.teardown();
  });

  /**
   * A registration of `name` under this suite's controller terms, swept through its deposit subsidy. The account's
   * resolver shared secret is sealed to `operatorPublicKey`, by default the key of the operator's entry.
   */
  const prepareRegistration = (args: {
    name: string;
    bootstrap?: PrivateKeyAccount;
    resolverSharedSecret?: Fr;
    operatorPublicKey?: Uint8Array;
  }): Promise<RegistrationFixture> =>
    prepareRegistrationSipa(publicClient, {
      chainId: rollupSetup.context.deployL1ContractsValues.l1Client.chain.id,
      contracts: { nameRegistry, accountMetadataRegistry, registrationSIPAFactory, accountFactory },
      domainOwner,
      nonce: domainNonces.take(),
      resolverOperator: resolverOperator.toString() as Address,
      operatorPublicKey: args.operatorPublicKey ?? operatorKey.publicKey,
      resolverSharedSecret: args.resolverSharedSecret,
      bootstrap: args.bootstrap,
      depositSubsidy: depositSubsidy.toString() as Address,
      operationExecutor: operationExecutor.toString() as Address,
      token: portal.token.address,
      recoveryCommitment,
      rollupVersion,
      recipient: rollupSetup.context.accounts[1],
      name: args.name,
      fee: REGISTRATION_FEE,
    });

  const broadcast = async (fixture: RegistrationFixture): Promise<PendingL1Operation> => {
    const { accounts, wallet } = rollupSetup.context;
    await new BatchCall(wallet, [
      notifySipaRecipient(portal.contract, accounts[1], {
        sharedSecretSalt: fixture.sharedSecretSalt,
        resweepable: false,
        intentHash: fixture.intentHash,
      }),
      broadcastL1Operation(broadcaster, fixture.operation),
    ]).send({ from: accounts[1] });
    const operationId = computeL1OperationId(fixture.operation);
    const discovered = await relayer.waitForOperation(operationId);
    expect(discovered.target.toString().toLowerCase()).toBe(depositSubsidy.toString().toLowerCase());
    return discovered;
  };

  /** Funds the SIPA the way a payer does, then broadcasts the sweep on L2 and waits for the relayer to see it. */
  const fundAndBroadcast = async (fixture: RegistrationFixture) => {
    const { l1Client } = rollupSetup.context.deployL1ContractsValues;
    await expectNoContractCode(l1Client, fixture.sipa);
    await waitForL1(l1Client, await portal.token.write.transfer([fixture.sipa, REGISTRATION_DEPOSIT]));
    return await broadcast(fixture);
  };

  /** The one sweep of `sipa`, once the relayer has run it. */
  const sweepOf = (sipa: Address, label: string) =>
    retryUntil(
      async () => {
        relayer.assertHealthy();
        const sweeps = await getSipaSweeps(publicClient, sipa);
        return sweeps.length === 1 ? sweeps[0] : undefined;
      },
      label,
      180,
      1,
    );

  it('mirrors the registration SIPA r1 install gas constants', async () => {
    const implementation = await readSIPAImplementation(publicClient, registrationSIPAFactory);
    expect(await readR1InstallGas(publicClient, implementation)).toEqual(R1_INSTALL_GAS);
  });

  it(
    'sweeps a broadcast registration: claims the name and deploys the account',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;

      const fixture = await prepareRegistration({ name: 'namehash(alice.oxide.eth)' });

      // A registration bundle is one deposit subsidy call with the record, its signatures, the r1 install and the sealed
      // resolver shared secret. It fits the 4k tier.
      expect(encodeL1OperationCalldata(fixture.operation.calldata).tier.method).toBe('broadcast_l1_operation_4k');

      await expectNoContractCode(l1Client, fixture.owner);
      expect(await readUserAddress(publicClient, nameRegistry, fixture.nameHash)).toBe(zeroAddress);

      fixture.operation = {
        ...fixture.operation,
        condition: L1OperationCondition.balance(
          EthAddress.fromString(portal.token.address),
          EthAddress.fromString(fixture.sipa),
        ),
      };
      await broadcast(fixture);
      const events = await fetchSipaEvents(
        rollupSetup.context.wallet,
        portal.contract.address,
        rollupSetup.context.accounts[1],
      );
      expect(
        events.some(
          event =>
            event.sharedSecretSalt.equals(fixture.sharedSecretSalt) &&
            event.intentHash === fixture.intentHash &&
            !event.resweepable,
        ),
      ).toBe(true);

      expect(await portal.token.read.balanceOf([fixture.sipa])).toBe(0n);
      expect(await readUserAddress(publicClient, nameRegistry, fixture.nameHash)).toBe(zeroAddress);
      await waitForL1(l1Client, await portal.token.write.transfer([fixture.sipa, REGISTRATION_DEPOSIT]));

      const sweep = await retryUntil(
        async () => {
          relayer.assertHealthy();
          const sweeps = await getSipaSweeps(publicClient, fixture.sipa);
          return sweeps.length === 1 ? sweeps[0] : undefined;
        },
        'registration SIPA sweep',
        120,
        1,
      );

      // (a) the name is registered to the record's owner
      expect(await readUserAddress(publicClient, nameRegistry, fixture.nameHash)).toBe(fixture.owner);
      expect(await readNameOf(publicClient, nameRegistry, fixture.owner)).toBe(fixture.nameHash);
      expect((await getUserRecord(publicClient, accountMetadataRegistry, fixture.owner)).l2Address).toBe(
        rollupSetup.context.accounts[1].toString(),
      );

      // (b) the owner's 4337 account is deployed, on the bootstrap key the proofs named
      await expectContractCode(l1Client, fixture.owner);
      expect(await getBootstrapOwner(publicClient, fixture.owner)).toBe(fixture.bootstrap.address);

      // (c) the sweep installed the r1 key through the EntryPoint, with no ETH on the account
      const authKeys = await getAuthKeys(publicClient, fixture.owner);
      expect(authKeys).toHaveLength(1);
      expect(authKeys[0].key).toEqual(fixture.r1Key);

      // (d) the funds moved as the committed routing said. One fee: the relayer's cut came out of it, the
      // table's beneficiary took the rest, and the whole remainder bridged.
      expect(await portal.token.read.balanceOf([FEE_BENEFICIARY])).toBe(REGISTRATION_FUNDER_CUT);
      expect(await portal.token.read.balanceOf([fixture.sipa])).toBe(0n);
      expect(sweep.amount).toBe(REGISTRATION_DEPOSIT - REGISTRATION_FEE);
    },
    TIMEOUT,
  );

  it(
    'sweeps a registration at the committed fee even after the registry swaps the controller',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const fixture = await prepareRegistration({ name: 'namehash(carol.oxide.eth)' });
      const feeBefore = await portal.token.read.balanceOf([FEE_BENEFICIARY]);
      const setController = async (registrationFee: bigint) => {
        const controller = await deployRegistrationController(
          l1Client,
          publicClient,
          nameRegistry,
          portal.token.address,
          REGISTRATION_MIN,
          registrationFee,
        );
        await setRegistrationFactory(l1Client, publicClient, controller, registrationSIPAFactory, true);
        await updateRegistrationController(l1Client, publicClient, nameRegistry, controller);
        return getAddress(controller);
      };

      // The registry swaps in a controller that asks three times the fee after the payer computed the address. The
      // intent committed the fee the payer was quoted, and the base pays only that, so the new controller can refuse
      // the sweep but cannot take the higher fee out of the funded deposit.
      await setController(REGISTRATION_FEE * 3n);
      const discovered = await fundAndBroadcast(fixture);
      await waitForL1(
        l1Client,
        await l1Client.writeContract({
          address: registrationSIPAFactory,
          abi: ISIPAFactoryAbi,
          functionName: 'deploySIPA',
          args: [fixture.intentHash, recoveryCommitment.toString() as Hex, false],
        }),
      );
      await expect(
        publicClient.simulateContract({
          account: l1Client.account,
          address: fixture.sipa,
          abi: SWEEP_ABI,
          functionName: 'sweep',
          args: [portal.token.address, l1Client.account.address, fixture.intentData, fixture.proofs],
        }),
      ).rejects.toThrow(/RegistrationController__FeeMismatch/);
      await relayer.waitForOperation(
        discovered.operationId,
        row => row.lastReason === 'simulation_reverted' || row.status === 'dropped',
      );
      expect(await portal.token.read.balanceOf([fixture.sipa])).toBe(REGISTRATION_DEPOSIT);
      expect(await readUserAddress(publicClient, nameRegistry, fixture.nameHash)).toBe(zeroAddress);

      // A controller back on the quoted schedule accepts the same intent. The SIPA now has code, so the relayer's
      // operation is a bare sweep. Its rebroadcast lets the relayer sweep it at the committed fee, and the funder
      // receives exactly its share.
      await setController(REGISTRATION_FEE);
      const sweepOnly = buildSipaSweepOperation({
        sipa: fixture.sipa,
        sweepArgs: {
          token: portal.token.address,
          relayer: operationExecutor.toString() as Address,
          intentData: fixture.intentData,
          proofs: fixture.proofs,
        },
        depositSubsidy: depositSubsidy.toString() as Address,
        payoutToken: portal.token.address,
        condition: L1OperationCondition.immediate(),
      });
      await broadcastL1Operation(broadcaster, sweepOnly).send({ from: rollupSetup.context.accounts[1] });
      const sweep = await retryUntil(
        async () => {
          relayer.assertHealthy();
          const sweeps = await getSipaSweeps(publicClient, fixture.sipa);
          return sweeps.length === 1 ? sweeps[0] : undefined;
        },
        'registration SIPA sweep after the controller swap',
        180,
        1,
      );

      expect(await readUserAddress(publicClient, nameRegistry, fixture.nameHash)).toBe(fixture.owner);
      expect(await portal.token.read.balanceOf([FEE_BENEFICIARY])).toBe(feeBefore + REGISTRATION_FUNDER_CUT);
      expect(await portal.token.read.balanceOf([fixture.sipa])).toBe(0n);
      expect(sweep.amount).toBe(REGISTRATION_DEPOSIT - REGISTRATION_FEE);
    },
    TIMEOUT,
  );

  it(
    'resolves a name registered with a handover through the gateway, and the wallet finds and sweeps the payment',
    async () => {
      const { l1Client } = rollupSetup.context.deployL1ContractsValues;
      const { accounts, wallet } = rollupSetup.context;
      const recipient = accounts[1];
      const operator = getAddress(resolverOperator.toString());
      const range = async () => ({ fromBlock: 0n, toBlock: await publicClient.getBlockNumber() });

      // The wallet derives the account from its master secret: the bootstrap key fixes the account's address, and the
      // resolver shared secret for the account's operator is sealed to the key that the operator's entry publishes.
      const msk = Fr.random();
      const resolverSharedSecret = deriveResolverSharedSecret(msk, operator);
      // The wallet reads the key from the operator's latest entry event, as its operator-records Query does.
      const history = await readResolverOperatorHistory(publicClient, accountMetadataRegistry, await range());
      const publicKey = history.filter(event => event.owner.toLowerCase() === operator.toLowerCase()).at(-1)!.publicKey;
      const fixture = await prepareRegistration({
        name: 'dave.oxide.eth',
        bootstrap: deriveBootstrapKey(msk),
        resolverSharedSecret,
        operatorPublicKey: hexToBytes(publicKey),
      });
      expect(fixture.record.sharedSecretCommitment).toBe(
        await deriveResolverSharedSecretCommitment(msk, operator, fixture.owner),
      );
      await fundAndBroadcast(fixture);
      await sweepOf(fixture.sipa, 'registration SIPA sweep');

      // The sweep wrote the record with the shared secret's commitment and posted the handover beside it.
      expect(await readUserAddress(publicClient, nameRegistry, fixture.nameHash)).toBe(fixture.owner);
      expect(await getUserRecord(publicClient, accountMetadataRegistry, fixture.owner)).toMatchObject({
        l2Address: recipient.toString(),
        sharedSecretCommitment: fixture.record.sharedSecretCommitment,
      });
      const handover = await readLatestResolverSharedSecretHandover(
        publicClient,
        accountMetadataRegistry,
        fixture.owner,
        operator,
        await range(),
      );
      expect(handover?.toLowerCase()).toBe(fixture.handover.toLowerCase());

      // A payer resolves the name with CCIP-Read. The gateway opens the handover, proves the salt of the account's
      // first nonce of the day, and the resolver verifies the proof against the record before it predicts the address.
      const day = Number((await publicClient.getBlock()).timestamp / SECONDS_PER_DAY);
      const payer = createPublicClient({ chain: l1Client.chain, transport: http(readL1RpcUrl) });
      const resolveData = encodeFunctionData({
        abi: ADDR_RESOLVER_ABI,
        functionName: 'addr',
        args: [fixture.nameHash],
      });
      const [resolved] = decodeAbiParameters(
        parseAbiParameters('address'),
        await callResolve(payer, sipaResolver, toHex(packetToBytes('dave.oxide.eth')), resolveData),
      );
      await expectNoContractCode(l1Client, resolved);
      await waitForL1(l1Client, await portal.token.write.transfer([resolved, PAYMENT]));

      // The wallet derives the addresses that the resolver can hand out from the same shared secret, and finds the paid one.
      const deployment: ResolverDeployment = {
        portal: portal.portal.address.toString() as Address,
        sipaFactory: rollupSetup.depositSIPAFactory.toString() as Address,
        protocol: 'factory',
        forwardingTable: rollupSetup.forwardingTable.toString() as Address,
        implementation: depositSIPAImplementation.toString() as Address,
        rollupVersion,
        recoveryAccount: fixture.owner,
        accountFactory,
        tokens: [
          {
            address: portal.token.address,
            symbol: await portal.token.read.symbol(),
            decimals: await portal.token.read.decimals(),
          },
        ],
        resolverOperator: operator,
      };
      const keys = {
        resolverSharedSecret: (owner: Address) => deriveResolverSharedSecret(msk, owner),
        selfSipaKey: deriveSelfSipaKey(msk),
        recipient,
      };
      const now = Number((await publicClient.getBlock()).timestamp) * 1000;
      const candidates = await createResolverWindow(RESOLVER_SLOTS)(keys, [deployment], [], now, new Set(), 2);
      const context = { recipient, l1ChainId: l1Client.chain.id, networkId: 'e2e', now };
      const payments = [];
      for (const candidate of candidates) {
        const balance = await portal.token.read.balanceOf([candidate.sipaAddress]);
        const fields = resolverPaymentFields(
          candidate,
          new Map([[portal.token.address.toLowerCase(), balance]]),
          context,
        );
        if (fields) {
          payments.push({ candidate, fields });
        }
      }
      expect(payments).toHaveLength(1);
      const [{ candidate, fields }] = payments;
      expect(getAddress(candidate.sipaAddress)).toBe(getAddress(resolved));
      expect({ day: candidate.day, nonce: candidate.nonce }).toEqual({ day, nonce: 0 });
      expect(fields).toMatchObject({ phase: 'sweeping', amountAtomic: PAYMENT.toString() });

      // The wallet broadcasts the address's sweep with its salt, and the relayer sweeps the payment into the portal.
      const { origin } = candidate;
      if (origin.protocol !== 'factory') {
        throw new Error(`The wallet derived a ${origin.protocol} address`);
      }
      const { intentHash } = origin;
      const operation = buildDepositSweepOperation(
        {
          token: portal.token.address,
          depositSIPAFactory: rollupSetup.depositSIPAFactory.toString() as Address,
          depositSIPAImplementation: depositSIPAImplementation.toString() as Address,
          depositSubsidy: depositSubsidy.toString() as Address,
          operationExecutor: operationExecutor.toString() as Address,
        },
        {
          sipa: candidate.sipaAddress,
          intentHash,
          intentData: encodeDepositIntentData(candidate.recipientHash as Hex),
        },
        { recoveryCommitment: Fr.fromHexString(origin.recoveryCommitment) },
      );
      const portalBalance = await portal.token.read.balanceOf([portal.portal.address.toString() as Address]);
      await new BatchCall(wallet, [
        notifySipaRecipient(portal.contract, recipient, {
          sharedSecretSalt: Fr.fromHexString(candidate.messageSecret),
          resweepable: true,
          intentHash,
        }),
        broadcastL1Operation(broadcaster, operation),
      ]).send({ from: recipient });
      const sweep = await sweepOf(candidate.sipaAddress, 'resolved SIPA sweep');
      expect(sweep.amount).toBe(PAYMENT - DEPOSIT_SWEEP_FEE);
      expect(await portal.token.read.balanceOf([candidate.sipaAddress])).toBe(0n);
      expect(await portal.token.read.balanceOf([portal.portal.address.toString() as Address])).toBe(
        portalBalance + sweep.amount,
      );
    },
    TIMEOUT,
  );
});
