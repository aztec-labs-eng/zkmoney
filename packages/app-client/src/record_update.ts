import type { AztecAddress } from '@aztec-labs/aztec.js/addresses';

import {
  CANONICAL_ENTRY_POINT_V08,
  type PackedUserOperation,
  buildUserOp,
  computeUserOpHash,
  getAccountNonce,
} from '@obsidion/l1-contracts/entrypoint.js';
import { type Call, type R1PublicKeyArg, encodeExecuteBatch, getAuthKeys } from '@obsidion/l1-contracts/account.js';
import { EntryPointAbi, NamePortalAbi } from '@obsidion/l1-contracts/artifacts.js';
import {
  type UserRecordArg,
  encodeSetUserRecord,
  userRecordStateHash,
} from '@obsidion/l1-contracts/account_metadata_registry.js';
import { readAccountMetadataRegistry, readRegistrationController } from '@obsidion/l1-contracts/name_registry.js';
import { readMetadataStateHash } from '@obsidion/l1-contracts/registration_controller.js';

import {
  type Address,
  type Hex,
  type Log,
  type PublicClient,
  encodeFunctionData,
  hexToBytes,
  isAddressEqual,
  parseEventLogs,
} from 'viem';

/**
 * How a metadata registry writes a record: the registry call that the account makes, and the `metadataStateHash` that
 * the registration controller reports after it. A registry of a new schema has its own write.
 */
export interface RecordWrite {
  data: Hex;
  stateHash: Hex;
}

/** A record update that the account's passkey signs: one zero-fee user operation that writes the record and notifies L2. */
export interface RecordUpdate {
  owner: Address;
  nameRegistry: Address;
  metadataRegistry: Address;
  namePortal: Address;
  /** The L2 recipient of the name notification. */
  namePortalRecipient: Hex;
  rollupVersion: bigint;
  record: UserRecordArg;
  write: RecordWrite;
  /** The index of the signing passkey in the account's auth keys. */
  keyIndex: bigint;
  /** The unsigned user operation, on nonce key 0. */
  userOp: PackedUserOperation;
  /** The hash of `userOp` that the canonical EntryPoint computes. The passkey signs it. */
  userOpHash: Hex;
}

/** What the chain shows about a record update now. A reorg can change it. */
export type RecordUpdateResult =
  /** No execution of the operation is in the logs that the reader read. `nonceUsed`: another operation took its nonce. */
  | { status: 'not-run'; nonceUsed: boolean }
  /** The account call failed. The nonce is used. `revertReason` is `0x` when the EntryPoint reports none. */
  | { status: 'failed'; txHash: Hex; revertReason: Hex }
  /** The record was written and L2 notified. `recordHeld`: the controller's state hash is still the update's. */
  | { status: 'succeeded'; txHash: Hex; notification: { key: Hex; index: bigint }; recordHeld: boolean };

/**
 * A record update of `owner` for the migration to `rollupVersion`: one user operation writes `record` to the current
 * metadata registry and notifies `namePortalRecipient` through the name portal. Its fees are zero and it has no
 * paymaster, so the account pays nothing.
 *
 * - There is no on-chain check that the record did not change since the build, so a pending update can overwrite a
 *   newer record. Send one record update for each account at a time, and serialize every user operation of the account
 *   on nonce key 0, passkey additions included.
 * - `namePortalRecipient` must be the recipient that the ClaimFPC of the destination is configured with: the gate of
 *   its registered rail reads the notification. The builder cannot check that.
 * - `write` defaults to `setUserRecord`. A registry of another schema needs its own `write`; its address alone does
 *   not show the schema.
 *
 * Throws when `publicClient` has no configured chain, when `metadataRegistry` is not the current registry of the name
 * registry, when the record and the notification name different rollup versions, when a recipient is zero, or when
 * the account does not hold `passkey`.
 */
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
    /** The public key of the passkey that signs. */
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

/** The id of the configured chain of `publicClient`. Throws when the client has no configured chain. */
export function configuredChainId(publicClient: PublicClient): number {
  const chainId = publicClient.chain?.id;
  if (chainId === undefined) {
    throw new Error('The public client needs a configured chain');
  }
  return chainId;
}

/**
 * Reads what the chain shows about `update`, from `logs` (for example a receipt's) or from the logs since `fromBlock`.
 * The EntryPoint reports an account call that fails without a revert of the relayer's transaction, and the nonce is
 * used anyway. Stop on `failed`.
 */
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

/** The calls of a user operation that writes the owner's record and then notifies L2 through the name portal. */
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

/** The receipt logs of the transaction that executed `update`, or none when no transaction since `fromBlock` did. */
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

/** The intrinsic gas of a call with `data`: the base cost and the calldata cost. */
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

/**
 * The verification gas limit of a passkey user operation: twice the 60k that the validation phase of a WebAuthn
 * signature uses with the P-256 precompile. The EntryPoint reserves the whole limit, so a relay's gas limit holds it.
 * `PasskeyUserOpGasTest` measures it.
 */
export const USER_OP_VERIFICATION_GAS = 120_000n;

/**
 * The verification gas limits that a signed passkey addition can carry: {@link USER_OP_VERIFICATION_GAS}, and the
 * 400k of an addition that a wallet up to 2026-12 signed and left pending.
 */
export const ADD_PASSKEY_VERIFICATION_GAS_LIMITS: readonly bigint[] = [USER_OP_VERIFICATION_GAS, 400_000n];

/**
 * The call gas limit of a record update: twice the 236k that a first write into a registry and `notify` need. An
 * overwrite needs 140k. The EntryPoint reserves the whole limit, and a lower one makes the account call fail and uses
 * the nonce. `PasskeyUserOpGasTest` measures it.
 */
export const RECORD_UPDATE_CALL_GAS = 480_000n;
