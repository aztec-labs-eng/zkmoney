import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  zeroHash,
} from 'viem';

import { AccountMetadataRegistryAbi } from './artifacts.js';

export type K1PointArg = { x: bigint; y: bigint };
export type UserRecordArg = {
  l2Address: Hex;
  rollupVersion: bigint;
  publicKey: K1PointArg;
  resolverOperator: Address;
};
export type ResolverOperatorArg = {
  publicKey: K1PointArg;
  l2Address: Hex;
  url: string;
  oxidePortal: Address;
};

export const RECORD_ABI = [
  {
    type: 'tuple',
    components: [
      { name: 'l2Address', type: 'bytes32' },
      { name: 'rollupVersion', type: 'uint256' },
      {
        name: 'publicKey',
        type: 'tuple',
        components: [
          { name: 'x', type: 'uint256' },
          { name: 'y', type: 'uint256' },
        ],
      },
      { name: 'resolverOperator', type: 'address' },
    ],
  },
] as const;

export function encodeUserRecordMetadata(record: UserRecordArg): Hex {
  return encodeAbiParameters(RECORD_ABI, [record]);
}

export function userRecordStateHash(record?: UserRecordArg): Hex {
  return record === undefined ? zeroHash : keccak256(encodeUserRecordMetadata(record));
}

export function encodeSetUserRecord(user: Address, record: UserRecordArg): Hex {
  return encodeFunctionData({
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'setUserRecord',
    args: [user, record],
  });
}

export function encodeUpdateL2Address(user: Address, l2Address: Hex, rollupVersion: bigint): Hex {
  return encodeFunctionData({
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'updateL2Address',
    args: [user, l2Address, rollupVersion],
  });
}

export function encodeUpdatePublicKey(user: Address, publicKey: K1PointArg): Hex {
  return encodeFunctionData({
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'updatePublicKey',
    args: [user, publicKey],
  });
}

export function encodeUpdateUserResolverOperator(user: Address, resolverOperator: Address): Hex {
  return encodeFunctionData({
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'updateUserResolverOperator',
    args: [user, resolverOperator],
  });
}

export async function getUserRecord(
  publicClient: PublicClient,
  registry: Address,
  user: Address,
): Promise<UserRecordArg> {
  return (await publicClient.readContract({
    address: registry,
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'getUserRecord',
    args: [user],
  } as any)) as UserRecordArg;
}

export async function hasUserRecord(publicClient: PublicClient, registry: Address, user: Address): Promise<boolean> {
  return (await publicClient.readContract({
    address: registry,
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'hasUserRecord',
    args: [user],
  } as any)) as boolean;
}

export async function readResolverOperator(
  publicClient: PublicClient,
  registry: Address,
  resolverOperator: Address,
): Promise<ResolverOperatorArg> {
  const [publicKey, l2Address, url, oxidePortal] = (await publicClient.readContract({
    address: registry,
    abi: AccountMetadataRegistryAbi,
    functionName: 'resolverOperators',
    args: [resolverOperator],
  } as any)) as [K1PointArg, Hex, string, Address];
  return { publicKey, l2Address, url, oxidePortal };
}

export async function setUserRecord(
  walletClient: WalletClient,
  publicClient: PublicClient,
  registry: Address,
  user: Address,
  record: UserRecordArg,
): Promise<void> {
  const hash = await walletClient.writeContract({
    address: registry,
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'setUserRecord',
    args: [user, record],
  } as any);
  await publicClient.waitForTransactionReceipt({ hash });
}

export async function setResolverOperator(
  walletClient: WalletClient,
  publicClient: PublicClient,
  registry: Address,
  entry: ResolverOperatorArg,
): Promise<void> {
  const hash = await walletClient.writeContract({
    address: registry,
    abi: AccountMetadataRegistryAbi,
    functionName: 'setResolverOperator',
    args: [entry],
  } as any);
  await publicClient.waitForTransactionReceipt({ hash });
}
