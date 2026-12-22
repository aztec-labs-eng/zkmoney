import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { EthAddress } from '@aztec-labs/foundation/eth-address';

import {
  CANONICAL_ENTRY_POINT_V08,
  type PackedUserOperation,
  buildUserOp,
  computeUserOpHash,
  getAccountNonce,
} from '@obsidion/l1-contracts/entrypoint.js';
import {
  type Call,
  type R1PublicKeyArg,
  type WebAuthnAuthArg,
  encodeExecuteBatch,
  encodeR1UserOpSignature,
  getAuthKeys,
} from '@obsidion/l1-contracts/account.js';
import { EntryPointAbi, ErrorsAbi, NamePortalAbi } from '@obsidion/l1-contracts/artifacts.js';
import {
  type UserRecordArg,
  encodeSetUserRecord,
  userRecordStateHash,
} from '@obsidion/l1-contracts/account_metadata_registry.js';
import { readAccountMetadataRegistry, readRegistrationController } from '@obsidion/l1-contracts/name_registry.js';
import { readMetadataStateHash } from '@obsidion/l1-contracts/registration_controller.js';
import { type BroadcastL1Operation, L1OperationCondition } from '@obsidion/l1-contracts/l1_operation_calldata.js';

import {
  type Address,
  BaseError,
  type Hex,
  type Log,
  type PublicClient,
  decodeErrorResult,
  encodeFunctionData,
  hexToBigInt,
  hexToBytes,
  isAddressEqual,
  parseEventLogs,
  slice,
} from 'viem';

export interface RecordWrite {
  data: Hex;
  stateHash: Hex;
}

export interface RecordUpdate {
  owner: Address;
  nameRegistry: Address;
  metadataRegistry: Address;
  namePortal: Address;
  namePortalRecipient: Hex;
  rollupVersion: bigint;
  record: UserRecordArg;
  write: RecordWrite;
  keyIndex: bigint;
  userOp: PackedUserOperation;
  userOpHash: Hex;
}

export type RecordUpdateResult =
  | { status: 'not-run'; nonceUsed: boolean }
  | { status: 'failed'; txHash: Hex; revertReason: Hex }
  | { status: 'succeeded'; txHash: Hex; notification: { key: Hex; index: bigint }; recordHeld: boolean };

export async function buildRecordUpdate(
  publicClient: PublicClient,
  args: {
    owner: Address;
    metadataRegistry: Address;
    namePortal: Address;
    namePortalRecipient: AztecAddress;
    rollupVersion: bigint;
    record: UserRecordArg;
    write?: RecordWrite;
    passkey: R1PublicKeyArg;
  },
): Promise<RecordUpdate> {
  const { owner, metadataRegistry, namePortal, rollupVersion, record } = args;
  const chainId = configuredChainId(publicClient);
  if (record.rollupVersion !== rollupVersion) {
    throw new Error(
      `The record names rollup version ${record.rollupVersion}, but the notification names ${rollupVersion}`,
    );
  }
  if (args.namePortalRecipient.isZero() || BigInt(record.l2Address) === 0n) {
    throw new Error('A record update needs a notification recipient and a record L2 address that are not zero');
  }
  const nameRegistry = await publicClient.readContract({
    address: namePortal,
    abi: NamePortalAbi,
    functionName: 'NAME_REGISTRY',
  });
  const [currentRegistry, authKeys, nonce] = await Promise.all([
    readAccountMetadataRegistry(publicClient, nameRegistry),
    getAuthKeys(publicClient, owner),
    getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, owner),
  ]);
  if (!isAddressEqual(currentRegistry, metadataRegistry)) {
    throw new Error(`The current metadata registry is ${currentRegistry}, not ${metadataRegistry}`);
  }
  const keyIndex = authKeys.findIndex(({ key }) => sameKey(key, args.passkey));
  if (keyIndex < 0) {
    throw new Error(`The account ${owner} has no passkey ${args.passkey.qx}`);
  }
  const namePortalRecipient = args.namePortalRecipient.toString() as Hex;
  const write = args.write ?? {
    data: encodeSetUserRecord(owner, record),
    stateHash: userRecordStateHash(record),
  };
  const userOp = buildUserOp({
    sender: owner,
    nonce,
    callData: encodeExecuteBatch(
      recordUpdateCalls({
        owner,
        metadataRegistry,
        writeData: write.data,
        namePortal,
        namePortalRecipient,
        rollupVersion,
      }),
    ),
    gas: {
      verificationGasLimit: USER_OP_VERIFICATION_GAS,
      callGasLimit: RECORD_UPDATE_CALL_GAS,
      preVerificationGas: 0n,
      maxFeePerGas: 0n,
      maxPriorityFeePerGas: 0n,
    },
  });
  return {
    owner,
    nameRegistry,
    metadataRegistry,
    namePortal,
    namePortalRecipient,
    rollupVersion,
    record,
    write,
    keyIndex: BigInt(keyIndex),
    userOp,
    userOpHash: computeUserOpHash(chainId, CANONICAL_ENTRY_POINT_V08, userOp),
  };
}

export function configuredChainId(publicClient: PublicClient): number {
  const chainId = publicClient.chain?.id;
  if (chainId === undefined) {
    throw new Error('The public client needs a configured chain');
  }
  return chainId;
}

export async function buildRecordUpdateOperation(
  publicClient: PublicClient,
  update: RecordUpdate,
  assertion: WebAuthnAuthArg,
  args: { target: Address; payoutToken: Address },
): Promise<BroadcastL1Operation> {
  const { owner, userOp } = update;
  const callGasLimit = hexToBigInt(slice(userOp.accountGasLimits, 16));
  await simulate(
    'account call',
    publicClient.call({
      account: CANONICAL_ENTRY_POINT_V08,
      to: owner,
      data: userOp.callData,
      gas: callGasLimit + intrinsicGas(userOp.callData),
    }),
  );
  const calldata = encodeFunctionData({
    abi: EntryPointAbi,
    functionName: 'handleOps',
    args: [[{ ...userOp, signature: encodeR1UserOpSignature(update.keyIndex, assertion) }], owner],
  });
  await simulate('signed operation', publicClient.call({ to: CANONICAL_ENTRY_POINT_V08, data: calldata }));
  return {
    target: EthAddress.fromString(args.target),
    payoutToken: EthAddress.fromString(args.payoutToken),
    calldata: Buffer.from(calldata.slice(2), 'hex'),
    condition: L1OperationCondition.immediate(),
  };
}

export async function readRecordUpdateResult(
  publicClient: PublicClient,
  update: RecordUpdate,
  from: { logs: readonly Log[] } | { fromBlock: bigint },
): Promise<RecordUpdateResult> {
  const logs = 'logs' in from ? from.logs : await logsOfExecution(publicClient, update, from.fromBlock);
  const unique = [...new Map(logs.filter(log => !log.removed).map(log => [logKey(log), log])).values()];
  const executions = parseEventLogs({
    abi: EntryPointAbi,
    eventName: 'UserOperationEvent',
    args: { userOpHash: update.userOpHash },
    logs: unique,
  }).filter(log => isAddressEqual(log.address, CANONICAL_ENTRY_POINT_V08));
  if (executions.length === 0) {
    const nonce = await getAccountNonce(publicClient, CANONICAL_ENTRY_POINT_V08, update.owner);
    return { status: 'not-run', nonceUsed: nonce > update.userOp.nonce };
  }
  if (executions.length > 1) {
    throw new Error(`The logs hold ${executions.length} executions of user operation ${update.userOpHash}`);
  }
  const { transactionHash: txHash, args: execution } = executions[0]!;
  const inTx = unique.filter(log => log.transactionHash === txHash);
  if (!execution.success) {
    const reason = parseEventLogs({
      abi: EntryPointAbi,
      eventName: 'UserOperationRevertReason',
      args: { userOpHash: update.userOpHash },
      logs: inTx,
    }).find(log => isAddressEqual(log.address, CANONICAL_ENTRY_POINT_V08));
    return { status: 'failed', txHash, revertReason: reason?.args.revertReason ?? '0x' };
  }
  const notifications = parseEventLogs({ abi: NamePortalAbi, eventName: 'NameNotified', logs: inTx }).filter(
    ({ address, args }) =>
      isAddressEqual(address, update.namePortal) &&
      isAddressEqual(args.user, update.owner) &&
      BigInt(args.l2Recipient) === BigInt(update.namePortalRecipient) &&
      args.rollupVersion === update.rollupVersion,
  );
  if (notifications.length !== 1) {
    throw new Error(`Transaction ${txHash} holds ${notifications.length} matching name notifications, not one`);
  }
  const { args: notified } = notifications[0]!;
  const controller = await readRegistrationController(publicClient, update.nameRegistry);
  const stateHash = await readMetadataStateHash(publicClient, controller, update.owner);
  return {
    status: 'succeeded',
    txHash,
    notification: { key: notified.key, index: notified.index },
    recordHeld: stateHash.toLowerCase() === update.write.stateHash.toLowerCase(),
  };
}

export function recordUpdateCalls(args: {
  owner: Address;
  metadataRegistry: Address;
  writeData: Hex;
  namePortal: Address;
  namePortalRecipient: Hex;
  rollupVersion: bigint;
}): Call[] {
  return [
    { target: args.metadataRegistry, value: 0n, data: args.writeData },
    {
      target: args.namePortal,
      value: 0n,
      data: encodeFunctionData({
        abi: NamePortalAbi,
        functionName: 'notify',
        args: [args.owner, args.namePortalRecipient, args.rollupVersion],
      }),
    },
  ];
}

async function logsOfExecution(publicClient: PublicClient, update: RecordUpdate, fromBlock: bigint): Promise<Log[]> {
  const [execution] = await publicClient.getContractEvents({
    address: CANONICAL_ENTRY_POINT_V08,
    abi: EntryPointAbi,
    eventName: 'UserOperationEvent',
    args: { userOpHash: update.userOpHash },
    fromBlock,
  });
  if (!execution) {
    return [];
  }
  return (await publicClient.getTransactionReceipt({ hash: execution.transactionHash })).logs;
}

async function simulate(label: string, call: Promise<unknown>): Promise<void> {
  try {
    await call;
  } catch (err) {
    const data = err instanceof BaseError ? revertData(err) : undefined;
    throw new Error(`The record update's ${label} reverts: ${data ? decodeRevert(data) : String(err)}`, {
      cause: err,
    });
  }
}

function revertData(err: BaseError): Hex | undefined {
  const found = err.walk(e => typeof (e as { data?: unknown }).data === 'string') as { data?: Hex } | null;
  return found?.data;
}

function decodeRevert(data: Hex): string {
  try {
    const { errorName, args } = decodeErrorResult({ abi: [...EntryPointAbi, ...ErrorsAbi], data });
    return `${errorName}(${(args ?? []).map(String).join(', ')})`;
  } catch {
    return data;
  }
}

export function intrinsicGas(data: Hex): bigint {
  const bytes = hexToBytes(data);
  const zeros = bytes.filter(b => b === 0).length;
  return 21_000n + 4n * BigInt(zeros) + 16n * BigInt(bytes.length - zeros);
}

function logKey(log: Log): string {
  return `${log.blockHash}:${log.transactionHash}:${log.logIndex}`;
}

function sameKey(a: R1PublicKeyArg, b: R1PublicKeyArg): boolean {
  return BigInt(a.qx) === BigInt(b.qx) && BigInt(a.qy) === BigInt(b.qy);
}

export const USER_OP_VERIFICATION_GAS = 400_000n;

export const RECORD_UPDATE_CALL_GAS = 600_000n;
