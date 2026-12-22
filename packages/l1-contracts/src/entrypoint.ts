import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  concatHex,
  hashTypedData,
  pad,
  toHex,
} from 'viem';
import { z } from 'zod';

import { EntryPointAbi } from './artifacts.js';
import { type ContractWriteResult, type WriteOptions, maybeWaitForReceipt } from '@oxide/l1-contracts/write_receipt.js';
import { addressSchema, bytes32Schema, hexSchema, uintSchema } from './zod.js';

export const CANONICAL_ENTRY_POINT_V08: Address = '0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108';

export type PackedUserOperation = {
  sender: Address;
  nonce: bigint;
  initCode: Hex;
  callData: Hex;
  accountGasLimits: Hex;
  preVerificationGas: bigint;
  gasFees: Hex;
  paymasterAndData: Hex;
  signature: Hex;
};

export type UserOpGas = {
  verificationGasLimit?: bigint;
  callGasLimit?: bigint;
  preVerificationGas?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
};

export const packedUserOperationSchema = z.object({
  sender: addressSchema,
  nonce: uintSchema,
  initCode: hexSchema,
  callData: hexSchema,
  accountGasLimits: bytes32Schema,
  preVerificationGas: uintSchema,
  gasFees: bytes32Schema,
  paymasterAndData: hexSchema,
  signature: hexSchema,
});

export type UserOpJson = Record<keyof PackedUserOperation, string>;

export function userOpToJson(op: PackedUserOperation): UserOpJson {
  return {
    sender: op.sender,
    nonce: op.nonce.toString(),
    initCode: op.initCode,
    callData: op.callData,
    accountGasLimits: op.accountGasLimits,
    preVerificationGas: op.preVerificationGas.toString(),
    gasFees: op.gasFees,
    paymasterAndData: op.paymasterAndData,
    signature: op.signature,
  };
}

export function packU128LimbsToBytes32(high: bigint, low: bigint): Hex {
  return concatHex([pad(toHex(high), { size: 16 }), pad(toHex(low), { size: 16 })]);
}

export function buildUserOp(params: {
  sender: Address;
  nonce: bigint;
  callData: Hex;
  initCode?: Hex;
  gas?: UserOpGas;
  paymasterAndData?: Hex;
  signature?: Hex;
}): PackedUserOperation {
  const gas = params.gas ?? {};
  const initCode = params.initCode ?? '0x';
  const verificationGasLimit = gas.verificationGasLimit ?? (initCode !== '0x' ? 300_000n : 150_000n);
  const callGasLimit = gas.callGasLimit ?? 300_000n;
  const maxPriorityFeePerGas = gas.maxPriorityFeePerGas ?? 1_000_000_000n;
  const maxFeePerGas = gas.maxFeePerGas ?? 2_000_000_000n;
  return {
    sender: params.sender,
    nonce: params.nonce,
    initCode,
    callData: params.callData,
    accountGasLimits: packU128LimbsToBytes32(verificationGasLimit, callGasLimit),
    preVerificationGas: gas.preVerificationGas ?? 200_000n,
    gasFees: packU128LimbsToBytes32(maxPriorityFeePerGas, maxFeePerGas),
    paymasterAndData: params.paymasterAndData ?? '0x',
    signature: params.signature ?? '0x',
  };
}

export async function getAccountNonce(
  publicClient: PublicClient,
  entryPoint: Address,
  account: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: entryPoint,
    abi: EntryPointAbi,
    functionName: 'getNonce',
    args: [account, 0n],
  } as any)) as bigint;
}

export async function getUserOpHash(
  publicClient: PublicClient,
  entryPoint: Address,
  userOp: PackedUserOperation,
): Promise<Hex> {
  return (await publicClient.readContract({
    address: entryPoint,
    abi: EntryPointAbi,
    functionName: 'getUserOpHash',
    args: [userOp],
  } as any)) as Hex;
}

export function computeUserOpHash(chainId: number, entryPoint: Address, userOp: PackedUserOperation): Hex {
  const { signature: _signature, ...message } = userOp;
  return hashTypedData({
    domain: { name: 'ERC4337', version: '1', chainId, verifyingContract: entryPoint },
    types: { PackedUserOperation: PACKED_USER_OPERATION_TYPE },
    primaryType: 'PackedUserOperation',
    message,
  });
}

export async function handleOps(
  walletClient: WalletClient,
  publicClient: PublicClient,
  entryPoint: Address,
  ops: PackedUserOperation[],
  beneficiary: Address,
  options: WriteOptions = {},
): Promise<ContractWriteResult> {
  const txHash = (await walletClient.writeContract({
    address: entryPoint,
    abi: EntryPointAbi,
    functionName: 'handleOps',
    args: [ops, beneficiary],
  } as any)) as Hex;
  return maybeWaitForReceipt(publicClient, txHash, options);
}

const PACKED_USER_OPERATION_TYPE = [
  { name: 'sender', type: 'address' },
  { name: 'nonce', type: 'uint256' },
  { name: 'initCode', type: 'bytes' },
  { name: 'callData', type: 'bytes' },
  { name: 'accountGasLimits', type: 'bytes32' },
  { name: 'preVerificationGas', type: 'uint256' },
  { name: 'gasFees', type: 'bytes32' },
  { name: 'paymasterAndData', type: 'bytes' },
] as const;
