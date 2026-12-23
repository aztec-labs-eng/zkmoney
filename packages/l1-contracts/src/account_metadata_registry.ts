import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  sha256,
  zeroHash,
} from 'viem';

import { AccountMetadataRegistryAbi } from './artifacts.js';

export type UserRecordArg = {
  l2Address: Hex;
  rollupVersion: bigint;
  /** The commitment to the account's resolver shared secret (`deriveSharedSecretCommitment` in resolver_shared_secret.ts). */
  sharedSecretCommitment: Hex;
  /** Which gateway operator serves this user (keys the ResolverOperator entry). */
  resolverOperator: Address;
};
export type ResolverOperatorArg = {
  /** The SHA-256 of the operator's public key, which `ResolverOperatorUpdated` carries. */
  publicKeyHash: Hex;
  l2Address: Hex;
  url: string;
  /** The operator's forwarding table. The resolver reads the table of its deposit factory, not this one. */
  oxidePortal: Address;
};

export const RECORD_ABI = [
  {
    type: 'tuple',
    components: [
      { name: 'l2Address', type: 'bytes32' },
      { name: 'rollupVersion', type: 'uint256' },
      { name: 'sharedSecretCommitment', type: 'bytes32' },
      { name: 'resolverOperator', type: 'address' },
    ],
  },
] as const;

/** Encode only the current UserRecord schema. A future controller supplies its own codec. */
export function encodeUserRecordMetadata(record: UserRecordArg): Hex {
  return encodeAbiParameters(RECORD_ABI, [record]);
}

/** The current schema's expected-state commitment. An absent record uses zero. */
export function userRecordStateHash(record?: UserRecordArg): Hex {
  return record === undefined ? zeroHash : keccak256(encodeUserRecordMetadata(record));
}

// Calldata builders for the user-or-controller-gated record functions. A user calls them from their 4337 account, so
// these are meant to be wrapped in an account `execute` / UserOp.

/**
 * A write that creates the record or changes its shared secret commitment or operator takes the shared secret's handover
 * (`sealResolverSharedSecret` in resolver_shared_secret.ts). Any other write takes none, or a handover that re-seals the
 * same shared secret.
 */
export function encodeSetUserRecord(user: Address, record: UserRecordArg, handover: Hex = '0x'): Hex {
  return encodeFunctionData({
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'setUserRecord',
    args: [user, record, handover],
  });
}

export function encodeUpdateL2Address(user: Address, l2Address: Hex, rollupVersion: bigint): Hex {
  return encodeFunctionData({
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'updateL2Address',
    args: [user, l2Address, rollupVersion],
  });
}

/**
 * Moves the user to `resolverOperator` with a new shared secret, or re-seals the current one, with a handover sealed to
 * that operator.
 */
export function encodeUpdateResolution(
  user: Address,
  resolverOperator: Address,
  sharedSecretCommitment: Hex,
  handover: Hex,
): Hex {
  return encodeFunctionData({
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'updateResolution',
    args: [user, resolverOperator, sharedSecretCommitment, handover],
  });
}

/** The user's record; reverts when the user has none in this registry (check `hasUserRecord` first). */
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
  const [publicKeyHash, l2Address, url, oxidePortal] = (await publicClient.readContract({
    address: registry,
    abi: AccountMetadataRegistryAbi,
    functionName: 'resolverOperators',
    args: [resolverOperator],
  } as any)) as [Hex, Hex, string, Address];
  return { publicKeyHash, l2Address, url, oxidePortal };
}

/// Write `user`'s record; `walletClient` must sign as `user` or as the blessed registration controller. `handover`
/// follows the rule of `encodeSetUserRecord`.
export async function setUserRecord(
  walletClient: WalletClient,
  publicClient: PublicClient,
  registry: Address,
  user: Address,
  record: UserRecordArg,
  handover: Hex = '0x',
): Promise<void> {
  const hash = await walletClient.writeContract({
    address: registry,
    abi: AccountMetadataRegistryAbi as any,
    functionName: 'setUserRecord',
    args: [user, record, handover],
  } as any);
  await publicClient.waitForTransactionReceipt({ hash });
}

/// Create or replace the caller's resolver-operator entry — an upsert keyed by msg.sender. The entry stores the
/// SHA-256 of `publicKey`, and `ResolverOperatorUpdated` carries the key itself. Discovery is via
/// `ResolverOperatorUpdated` events; the registry keeps no operator enumeration.
export async function setResolverOperator(
  walletClient: WalletClient,
  publicClient: PublicClient,
  registry: Address,
  entry: Omit<ResolverOperatorArg, 'publicKeyHash'>,
  publicKey: Hex,
): Promise<void> {
  const hash = await walletClient.writeContract({
    address: registry,
    abi: AccountMetadataRegistryAbi,
    functionName: 'setResolverOperator',
    args: [{ ...entry, publicKeyHash: sha256(publicKey) }, publicKey],
  } as any);
  await publicClient.waitForTransactionReceipt({ hash });
}
