import { TestERC20Abi } from '@aztec-foundation/l1-artifacts/TestERC20Abi';
import { TestERC20Bytecode } from '@aztec-foundation/l1-artifacts/TestERC20Bytecode';
import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { Fr } from '@aztec-labs/aztec.js/fields';
import type { ExtendedViemWalletClient } from '@aztec-labs/ethereum/types';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { TX_AMOUNT_CAP } from '@oxide/end-to-end/dest/src/test_utils/portal/portal_factory.js';
import { deployPortalFactory } from '@oxide/l1-contracts';
import { computeRecipientCommitment } from '@oxide/oxide-lib/recipient_commitment.js';

import { MockVerifierAbi, MockVerifierBytecode } from '@obsidion/l1-contracts/abis/MockVerifier.js';
import { defaultForwardingTableFees } from '@obsidion/l1-contracts/deploy/deploy_forwarding_table.js';
import { deployNameRegistryStack } from '@obsidion/l1-contracts/deploy/deploy_name_registry_stack.js';
import { deployOperationExecutor } from '@obsidion/l1-contracts/deploy/deploy_operation_executor.js';
import { deployOxideAccountFactory } from '@obsidion/l1-contracts/deploy/deploy_oxide_account_factory.js';
import { encodeDepositIntentData } from '@obsidion/l1-contracts/intent.js';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';
import { predictSIPA, readSIPAImplementation } from '@obsidion/l1-contracts/sipa_factory.js';
import { buildSipaDeployAndSweepOperation } from '@obsidion/l1-contracts/sipa_sweep_operation.js';
import {
  type Address,
  type GetContractReturnType,
  type Hex,
  type PublicClient,
  bytesToHex,
  createPublicClient,
  getContract,
  http,
  keccak256,
} from 'viem';

import { deploy, waitForL1 } from '../l1/l1.js';
import { deployLocalTeeRegistry } from '../tee/deploy_local_tee_registry.js';
import { addTestForwardingTableRows, deployTestForwardingTable } from './forwarding_table.js';

const MAX_UINT256 = (1n << 256n) - 1n;

export interface DeployedDepositL1 {
  token: Address;
  nameRegistry: Address;
  accountMetadataRegistry: Address;
  depositSIPAFactory: Address;
  depositSIPAImplementation: Address;
  portal: Address;
  operationExecutor: Address;
}

export function depositToken(
  l1Client: ExtendedViemWalletClient,
  address: Address,
): GetContractReturnType<typeof TestERC20Abi, ExtendedViemWalletClient> {
  return getContract({ address, abi: TestERC20Abi, client: l1Client });
}

/**
 * Deploys a portal with its deposit path: a token minted to the deployer, a forwarding table, the name registry stack
 * with the deposit and the registration SIPA factories on that table, and an operation executor.
 */
export async function deployDepositL1(
  l1Client: ExtendedViemWalletClient,
  args: {
    l1RpcUrl: string;
    broadcaster: Fr;
    aztec: {
      registry: Address;
      rollupVersion: bigint;
    };
    /** What the deployer is minted. */
    mintAmount: bigint;
  },
): Promise<DeployedDepositL1> {
  if (!l1Client.chain) {
    throw new Error('L1 client does not expose a chain');
  }
  const publicClient = createPublicClient({
    chain: l1Client.chain,
    transport: http(args.l1RpcUrl),
    ccipRead: false,
  });
  const token = await deploy(l1Client, TestERC20Abi, TestERC20Bytecode, [
    'Oxide E2E USD',
    'oUSD',
    l1Client.account.address,
  ]);
  const tokenContract = getContract({ address: token, abi: TestERC20Abi, client: l1Client });
  await waitForL1(l1Client, await tokenContract.write.mint([l1Client.account.address, args.mintAmount]));

  const verifier = await deploy(l1Client, MockVerifierAbi, MockVerifierBytecode);
  // The factories pin the table, so it comes first. Its rows key the fees by factory, so they come after.
  const forwardingTable = await deployTestForwardingTable(l1Client, publicClient, args.aztec.rollupVersion);
  const accountFactory = await deployOxideAccountFactory(l1Client, publicClient);
  const { nameRegistry, accountMetadataRegistry, depositSIPAFactory, registrationSIPAFactory } =
    await deployNameRegistryStack(l1Client, publicClient, {
      verifier,
      domainOwner: l1Client.account.address,
      forwardingTable,
      accountFactory,
      aztecRegistry: args.aztec.registry,
    });
  const teeRegistry = await deployLocalTeeRegistry(l1Client, {
    registry: EthAddress.fromString(args.aztec.registry),
    rollupVersion: args.aztec.rollupVersion,
  });
  const factory = await deployPortalFactory(l1Client, {
    owner: EthAddress.fromString(l1Client.account.address),
    teeRegistry: teeRegistry.address,
    registry: EthAddress.fromString(args.aztec.registry),
    rollupVersion: args.aztec.rollupVersion,
    verifiers: {
      frozenNotes: EthAddress.fromString(verifier),
      frozenDeposits: EthAddress.fromString(verifier),
      unprocessedDeposit: EthAddress.fromString(verifier),
    },
  });
  const { portal } = await factory.deployPortal(
    {
      underlying: EthAddress.fromString(token),
      txAmountCap: TX_AMOUNT_CAP,
      rate: 0n,
      globalLimit: MAX_UINT256,
    },
    AztecAddress.fromFieldUnsafe(args.broadcaster),
    { waitForReceipt: true },
  );

  const portalAddress = portal.address.toString() as Address;
  // A SIPA reaches the portal through its factory's forwarding table, so the table must list the token for the
  // SIPA's factory.
  await addTestForwardingTableRows(l1Client, publicClient, forwardingTable, {
    rows: [{ token, portal: portalAddress }],
    fees: defaultForwardingTableFees({ depositSIPAFactory, registrationSIPAFactory }),
  });
  const depositSIPAImplementation = await readSIPAImplementation(publicClient, depositSIPAFactory);
  const operationExecutor = (await deployOperationExecutor(l1Client)).toString() as Address;
  return {
    token,
    nameRegistry,
    accountMetadataRegistry,
    depositSIPAFactory,
    depositSIPAImplementation,
    portal: portalAddress,
    operationExecutor,
  };
}

/**
 * Derives the L1 address a SIPA will have from the parameters it will be broadcast with, so a test can fund it
 * first, the way a real sender does: a wallet broadcasts the sweep of a SIPA once it holds a deposit. A received
 * deposit's intent is the recipient commitment alone, with no proofs; the SIPA address commits to its keccak.
 */
export async function prepareSipa(
  publicClient: PublicClient,
  l1: Pick<DeployedDepositL1, 'depositSIPAFactory'>,
  args: { recipient: AztecAddress; recoveryCommitment: Fr },
): Promise<{ intentData: Hex; intentHash: Hex; sipa: Address }> {
  const sharedSecretSalt = Fr.random();
  const recipientCommitment = await computeRecipientCommitment(sharedSecretSalt, args.recipient);
  const intentData = encodeDepositIntentData(bytesToHex(recipientCommitment.toBuffer()));
  const intentHash = keccak256(intentData);
  // Resweepable, as every CCIP resolution is.
  const sipa = await predictSIPA(publicClient, l1.depositSIPAFactory, {
    intentHash,
    recoveryCommitment: args.recoveryCommitment.toString() as Hex,
    resweepable: true,
  });
  return { intentData, intentHash, sipa };
}

/**
 * The L1 operation that deploys the deposit SIPA that `prepareSipa` predicted and sweeps `l1.token` from it. A relayer
 * can execute it at once, and it pays the relayer in `l1.token`.
 */
export function buildDepositSweepOperation(
  l1: Pick<DeployedDepositL1, 'token' | 'depositSIPAFactory' | 'depositSIPAImplementation' | 'operationExecutor'>,
  prepared: { sipa: Address; intentHash: Hex; intentData: Hex },
  args: { recoveryCommitment: Fr },
): BroadcastL1Operation {
  return buildSipaDeployAndSweepOperation({
    sipa: prepared.sipa,
    sipaFactory: l1.depositSIPAFactory,
    deployArgs: {
      implementation: l1.depositSIPAImplementation,
      intentHash: prepared.intentHash,
      recoveryCommitment: args.recoveryCommitment.toString() as Hex,
      resweepable: true,
    },
    sweepArgs: { token: l1.token, relayer: l1.operationExecutor, intentData: prepared.intentData, proofs: '0x' },
    payoutToken: l1.token,
    condition: L1OperationCondition.immediate(),
  });
}

/** The successful receipts of the transactions that swept `sipa`: the txs behind a token Transfer out of the SIPA. */
export async function findSweepReceipts(l1Client: ExtendedViemWalletClient, token: Address, sipa: Address) {
  const transfers = await l1Client.getContractEvents({
    address: token,
    abi: TestERC20Abi,
    eventName: 'Transfer',
    args: { from: sipa },
    fromBlock: 0n,
  });
  // A sweep moves tokens out of the SIPA more than once (the fee and the credit), so each tx is read once.
  const hashes = [...new Set(transfers.map(log => log.transactionHash))];
  const receipts = await Promise.all(hashes.map(hash => l1Client.getTransactionReceipt({ hash })));
  return receipts.filter(receipt => receipt.status === 'success');
}
