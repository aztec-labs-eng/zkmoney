// The one setup of the verified deposit suites: the token's one portal, whose DepositAuth authorizes deposits, the
// verified SIPA factory on the token's row of the forwarding table, the deployment's Broadcaster, an account that holds
// a credential, and the unchanged relayer of the portal.
import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { BatchCall } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { L1_DIRECT_WRITE_ACCOUNT_INDEX } from '@aztec-labs/end-to-end/fixtures/fixtures.js';
import { getLogger } from '@aztec-labs/end-to-end/fixtures/utils.js';
import { deployMulticall3 } from '@aztec-labs/ethereum/contracts';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { retryUntil } from '@aztec-labs/foundation/retry';
import { ExecutionPayload } from '@aztec-labs/stdlib/tx';

import { getL1RpcUrl } from '@oxide/end-to-end/dest/src/test_utils/l1/l1.js';
import { TX_AMOUNT_CAP } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';
import { VERIFIED_TIER, VERIFIED_TIER_LIMIT } from '@oxide/end-to-end/dest/src/test_utils/portal/authorized_deposit.js';
import { OxidePortalAbi } from '@oxide/l1-contracts/abis/OxidePortal.js';
import { RollupCheckpointLog } from '@oxide/l1-contracts/rollup_checkpoint_log.js';
import { DepositAuthContract } from '@oxide/noir-contracts.js/DepositAuth';
import { StubCredentialsContract } from '@oxide/noir-contracts.js/StubCredentials';
import type { DepositAuthorizationDomain } from '@oxide/oxide-lib/authorization.js';

import { BroadcasterContract, getBroadcasterArtifact } from '@obsidion/contracts';
import { NameRegistryAbi } from '@obsidion/l1-contracts/abis/NameRegistry.js';
import { accountPersonalSignHash } from '@obsidion/l1-contracts/account.js';
import { VerifiedDepositSIPAFactoryAbi, VerifiedDepositSIPAFactoryBytecode } from '@obsidion/l1-contracts/artifacts.js';
import { deployContract } from '@obsidion/l1-contracts/deploy/deploy_contract.js';
import {
  DEPOSIT_SWEEP_FEE,
  addForwardingTableFactories,
  defaultForwardingTableFees,
} from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { type BroadcastL1Operation, computeL1OperationId } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { readSIPAImplementation } from '@obsidion/l1-contracts/sipa_factory.js';
import { sipaERC20RecoveryDigest } from '@obsidion/l1-contracts/sipa_recovery.js';
import { isContractDeployed } from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import { DEFAULT_FLASHBOTS_BLOCK_RANGE } from '@obsidion/oxide-relayer/index.js';
import {
  type HeldWitness,
  type SentAuthorization,
  type VerifiedSipa,
  buildSipaRecoverCall,
  buildVerifiedAuthorization,
  buildVerifiedSweepBroadcast,
  buildVerifiedSweepOperation,
  prepareVerifiedSipa,
  readVerifiedWitness,
} from '@obsidion/sdk';
import {
  type Address,
  type Hex,
  type PublicClient,
  bytesToHex,
  createPublicClient,
  decodeFunctionData,
  http,
  keccak256,
} from 'viem';
import { type PrivateKeyAccount, privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';

import { addTestForwardingTableRows } from '../test_utils/deposit/forwarding_table.js';
import { DomainNonces, deployNamedAccount } from '../test_utils/deposit/identity_sweeps.js';
import { FLOOR_CLEARING_ETH_USD, setEthUsdPrice } from '../test_utils/l1/gas.js';
import { getL1PrivateKey, waitForL1 } from '../test_utils/l1/l1.js';
import type { Portal } from '../test_utils/portal/portal.js';
import { PortalFactory } from '../test_utils/portal/portal_factory.js';
import { RelayerHarness, relayerDeploymentFor } from '../test_utils/relayer_harness.js';
import { RollupSetup } from '../test_utils/rollup/rollup_setup.js';

const DAY = 24n * 60n * 60n;
/** What the suite's L1 account holds to fund the SIPAs. */
const FUNDS = 20n * TX_AMOUNT_CAP;
/** The factory's errors and the portal's, which pass through the SIPA, so a revert is named. */
const FACTORY_ABI = [...VerifiedDepositSIPAFactoryAbi, ...OxidePortalAbi.filter(item => item.type === 'error')];

/** A verified SIPA of the suite, with what its account needs to store each deposit. */
export type SuiteSipa = VerifiedSipa & { account: AztecAddress; salt: Fr };

/** A sweep operation and the witness that it carries. */
export type VerifiedSweep = { operation: BroadcastL1Operation } & Exclude<HeldWitness, { kind: 'none' }>;

export interface VerifiedDepositSetup {
  rollupSetup: RollupSetup;
  l1Client: ExtendedViemWalletClient;
  l1PublicClient: PublicClient;
  /** The account that holds the credential and receives each deposit. */
  user: AztecAddress;
  /**
   * The token's one portal. It takes plain and authorized deposits, and the relayer sends through its
   * OperationExecutor.
   */
  portal: Portal;
  /** Gives a credential to its caller. No proof is checked. */
  credentials: StubCredentialsContract;
  /** The portal's `DepositAuth`, with the tier {@link VERIFIED_TIER} and its limit at the portal. */
  depositAuth: DepositAuthContract;
  /** The sender, the recipient and the network of an authorization message to the portal. */
  authorizationDomain: DepositAuthorizationDomain;
  /** The rollup's checkpoint log on L1. */
  checkpointLog: RollupCheckpointLog;
  /** The Broadcaster of the deployment, which the relayer reads. */
  broadcaster: BroadcasterContract;
  /** The verified SIPA factory. The token's row of the rollup's forwarding table lists it beside the deposit factory. */
  verifiedSIPAFactory: Address;
  /** The sweep tip of the verified factory in that row. */
  sweepTip: bigint;
  /** The deadline of each authorization of the suite. */
  deadline: bigint;
  /** The Oxide account that recovers the suite's SIPAs, and the key that signs for it. */
  recovery: { owner: Address; bootstrap: PrivateKeyAccount };
  relayer: RelayerHarness;
  relayerAddress: EthAddress;
  /** A new verified SIPA of `account`, by default `user`, for a new salt. */
  prepareSipa(account?: AztecAddress): Promise<SuiteSipa>;
  /** The user authorizes `sipa` at the portal, sending the call itself. */
  authorize(sipa: SuiteSipa): Promise<SentAuthorization>;
  /** The sweep operation of `sipa`, once L1 has a witness for its authorization. */
  sweepOperation(sipa: VerifiedSipa, sent: SentAuthorization): Promise<VerifiedSweep>;
  /**
   * The user broadcasts `operation` on the deployment's Broadcaster and returns its ID. The first broadcast for a SIPA
   * also sends its account the `SIPA` event, as the wallet does.
   */
  broadcast(operation: BroadcastL1Operation): Promise<Hex>;
  /** Simulates the factory call of `operation` on L1. */
  simulateSweep(operation: BroadcastL1Operation): Promise<unknown>;
  /** Sends `amount` of the token to `sipa`, as a depositor does. */
  fund(sipa: Address, amount: bigint): Promise<void>;
  /** The recovery account moves the token that `sipa` holds to `target`. */
  recover(sipa: SuiteSipa, target: Address): Promise<void>;
  teardown(): Promise<void>;
}

export async function setupVerifiedDeposit(): Promise<VerifiedDepositSetup> {
  // Automine does not prove, so with the default one-epoch proof window the archiver prunes the chain mid-suite.
  const rollupSetup = await RollupSetup.create({ setupOptions: { aztecProofSubmissionEpochs: 16 } });
  const { accounts, aztecNode, wallet, deployL1ContractsValues } = rollupSetup.context;
  const { l1Client, l1ContractAddresses, rollupVersion } = deployL1ContractsValues;
  const l1PublicClient = createPublicClient({ chain: foundry, transport: http(getL1RpcUrl(rollupSetup)) });
  const [user] = accounts;

  const { contract: credentials } = await StubCredentialsContract.deploy(wallet).send({ from: user });
  const { contract: depositAuth } = await DepositAuthContract.deploy(wallet, user).send({ from: user });
  await depositAuth.methods
    // eslint-disable-next-line camelcase
    .add_tier(VERIFIED_TIER, { credentials: credentials.address, policy_id: 0 })
    .send({ from: user });
  const portal = await new PortalFactory(rollupSetup).deployPortal({
    mintAmount: FUNDS,
    depositAuth: depositAuth.address,
  });
  const l1Portal = portal.portal.address;
  await depositAuth.methods.set_limit(VERIFIED_TIER, l1Portal, VERIFIED_TIER_LIMIT).send({ from: user });
  const token = portal.token.address;
  const { contract: broadcaster } = await BroadcasterContract.deploy(wallet, await getBroadcasterArtifact()).send({
    from: user,
  });

  // The token's row lists the deposit and registration factories, and the verified factory beside them.
  const forwardingTable = rollupSetup.forwardingTable.toString() as Address;
  await addTestForwardingTableRows(l1Client, l1PublicClient, forwardingTable, {
    rows: [{ token, portal: l1Portal.toString() as Address }],
    fees: defaultForwardingTableFees(rollupSetup.sipaFactories),
  });
  const verifiedSIPAFactory = await deployContract(
    l1Client,
    l1PublicClient,
    VerifiedDepositSIPAFactoryAbi,
    VerifiedDepositSIPAFactoryBytecode,
    [forwardingTable],
  );
  const sweepTip = DEPOSIT_SWEEP_FEE;
  await addForwardingTableFactories(l1Client, l1PublicClient, forwardingTable, token, [
    { sipaFactory: verifiedSIPAFactory, beneficiaryFee: 0n, sweepTip },
  ]);

  const recovery = await deployNamedAccount(l1Client, l1PublicClient, {
    contracts: {
      nameRegistry: rollupSetup.nameRegistry.toString() as Address,
      accountMetadataRegistry: await l1PublicClient.readContract({
        address: rollupSetup.nameRegistry.toString() as Address,
        abi: NameRegistryAbi,
        functionName: 'accountMetadataRegistry',
      }),
      registrationSIPAFactory: rollupSetup.registrationSIPAFactory.toString() as Address,
      accountFactory: rollupSetup.accountFactory.toString() as Address,
    },
    // `RollupSetup` makes the direct-write account the deployer, so it is the NameRegistry's domain owner.
    domainOwner: privateKeyToAccount(getL1PrivateKey(L1_DIRECT_WRITE_ACCOUNT_INDEX)),
    nonce: new DomainNonces().take(),
    name: 'verified-recovery.oxide.eth',
  });

  const authorizationDomain: DepositAuthorizationDomain = {
    depositAuth: depositAuth.address,
    l1Portal,
    l1ChainId: BigInt(l1Client.chain.id),
    rollupVersion: BigInt(rollupVersion),
  };

  // A clone that has no code is recovered through Multicall3.
  await deployMulticall3(l1Client, getLogger());

  const deadline = (await l1PublicClient.getBlock()).timestamp + DAY;
  await credentials.methods.issue(0, deadline + 30n * DAY).send({ from: user });

  // The sweep tip clears the relayer's floor at this price.
  await setEthUsdPrice(rollupSetup, FLOOR_CLEARING_ETH_USD);
  const relayerPrivateKey = getL1PrivateKey(9);
  const relayer = await RelayerHarness.start({
    rollupSetup,
    tempDirPrefix: 'oxide-relayer-verified-deposit-e2e-',
    relayerPrivateKey,
    deployment: relayerDeploymentFor(portal, rollupSetup, {
      broadcaster: broadcaster.address.toString(),
      operationExecutor: portal.operationExecutorAddress.toString(),
    }),
    teeSigner: portal.signer,
    config: {
      readL1RpcUrl: getL1RpcUrl(rollupSetup),
      flashbotsBlockRange: DEFAULT_FLASHBOTS_BLOCK_RANGE,
      modes: ['l1-operations'],
      signer: { backend: 'env', privateKeyEnvVar: 'OXIDE_E2E_RELAYER_PRIVATE_KEY' },
      disableSubmission: false,
      allowUnprofitable: false,
      l1OperationsPollIntervalMs: 2_000,
      l1OperationsSubmission: { retryBackoffMs: 0, maxPendingAgeMs: 48 * 60 * 60_000 },
    },
  });

  // The SIPAs of the suite by address, and those whose account has its `SIPA` event.
  const sipas = new Map<string, SuiteSipa>();
  const notified = new Set<string>();

  return {
    rollupSetup,
    l1Client,
    l1PublicClient,
    user,
    portal,
    credentials,
    depositAuth,
    authorizationDomain,
    checkpointLog: new RollupCheckpointLog(l1PublicClient, l1ContractAddresses.rollupAddress.toString()),
    broadcaster,
    verifiedSIPAFactory,
    sweepTip,
    deadline,
    recovery,
    relayer,
    relayerAddress: EthAddress.fromString(privateKeyToAccount(relayerPrivateKey).address),
    prepareSipa: async (account = user) => {
      const salt = Fr.random();
      const sipa = await prepareVerifiedSipa(l1PublicClient, {
        factory: verifiedSIPAFactory,
        user: account,
        salt,
        recoveryAccount: EthAddress.fromString(recovery.owner),
      });
      const suiteSipa = { ...sipa, account, salt };
      sipas.set(sipa.sipa.toLowerCase(), suiteSipa);
      return suiteSipa;
    },
    authorize: async sipa => {
      const { innerCalls, authorization } = await buildVerifiedAuthorization(
        depositAuth,
        {
          user,
          portal: l1Portal,
          depositor: EthAddress.fromString(sipa.sipa),
          salt: sipa.salt,
          tier: VERIFIED_TIER,
          held: VERIFIED_TIER,
          deadline,
        },
        { from: user },
      );
      const { receipt } = await wallet.sendTx(new ExecutionPayload(innerCalls, [], []), { from: user });
      return { authorization, domain: authorizationDomain, txHash: receipt.txHash };
    },
    sweepOperation: async (sipa, sent) => {
      const held = await retryUntil(
        async () => {
          const witness = await readVerifiedWitness({
            chain: aztecNode,
            l1: { client: l1PublicClient, rollup: l1ContractAddresses.rollupAddress.toString() as Address },
            sent,
          });
          return witness.kind === 'none' ? undefined : witness;
        },
        'a witness on L1 for the authorization',
        120,
        1,
      );
      const operation = buildVerifiedSweepOperation({
        sipa,
        sent,
        witness: held.witness,
        token,
        operationExecutor: portal.operationExecutorAddress.toString() as Address,
      });
      return { operation, ...held };
    },
    broadcast: async operation => {
      const sipa = sipas.get(operation.condition.recipient.toString().toLowerCase())!;
      const first = !notified.has(sipa.sipa.toLowerCase());
      const calls = buildVerifiedSweepBroadcast({
        broadcaster,
        operation,
        notify: first ? { token: portal.contract, sipa, recipient: sipa.account, salt: sipa.salt } : undefined,
      });
      await new BatchCall(wallet, calls).send({ from: user });
      notified.add(sipa.sipa.toLowerCase());
      return computeL1OperationId(operation);
    },
    simulateSweep: operation => {
      const call = decodeFunctionData({ abi: VerifiedDepositSIPAFactoryAbi, data: bytesToHex(operation.calldata) });
      if (call.functionName !== 'deployAndSweep') {
        throw new Error(`the sweep broadcast calls ${call.functionName}`);
      }
      return l1Client.simulateContract({
        address: verifiedSIPAFactory,
        abi: FACTORY_ABI,
        functionName: 'deployAndSweep',
        args: call.args,
      });
    },
    fund: async (sipa, amount) => waitForL1(l1Client, await portal.token.write.transfer([sipa, amount])),
    // As the wallet's recovery builds it: the sdk's call, deploying a clone that has no code first.
    recover: async (sipa, target) => {
      const chainId = await l1PublicClient.getChainId();
      const nonce = Fr.random().toString() as Hex;
      const digest = sipaERC20RecoveryDigest(sipa.sipa, BigInt(chainId), target, token, nonce);
      const call = buildSipaRecoverCall({
        deployed: await isContractDeployed(l1PublicClient, sipa.sipa),
        deployment: {
          protocol: 'account',
          sipaFactory: sipa.factory,
          args: {
            implementation: await readSIPAImplementation(l1PublicClient, sipa.factory),
            intentHash: keccak256(sipa.intentData),
            recoveryCommitment: sipa.recoveryCommitment,
            resweepable: true,
          },
        },
        recoveries: [
          {
            protocol: 'account',
            sipa: sipa.sipa,
            token,
            target,
            nonce,
            account: recovery.owner,
            sharedSecretSalt: sipa.salt.toString() as Hex,
            signature: await recovery.bootstrap.sign({
              hash: accountPersonalSignHash(recovery.owner, chainId, digest),
            }),
          },
        ],
      });
      await waitForL1(l1Client, await l1Client.sendTransaction(call));
    },
    teardown: async () => {
      await relayer.stop();
      await rollupSetup.teardown();
    },
  };
}
