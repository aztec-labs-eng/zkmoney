import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';
import { type PublicClient, type WalletClient, decodeFunctionData, keccak256, sha256, toHex, zeroHash } from 'viem';

import {
  encodeSetUserRecord,
  encodeUpdateResolution,
  encodeUserRecordMetadata,
  setResolverOperator,
  userRecordStateHash,
} from './account_metadata_registry.js';
import { AccountMetadataRegistryAbi } from './artifacts.js';
import { OPERATOR_PUBLIC_KEY_BYTES, RESOLVER_SHARED_SECRET_HANDOVER_BYTES } from './resolver_shared_secret.js';

const RECORD = {
  l2Address: toHex(11n, { size: 32 }),
  rollupVersion: 7n,
  sharedSecretCommitment: toHex(13n, { size: 32 }),
  resolverOperator: '0x1111111111111111111111111111111111111111',
} as const;
const USER = '0x2222222222222222222222222222222222222222';
const HANDOVER = toHex(new Uint8Array(RESOLVER_SHARED_SECRET_HANDOVER_BYTES).fill(7));

// Keep the golden value in sync with l1-contracts/test/periphery/registration/MetadataStateHash.t.sol.
describe('user record state hash', () => {
  it('hashes the abi-encoded record, and zero for an absent record', () => {
    expect(userRecordStateHash(RECORD)).toBe('0x1acd79d696b7882b91c0ec78c571172a6745141aee61bbfca4c3209913fdb034');
    expect(userRecordStateHash(RECORD)).toBe(keccak256(encodeUserRecordMetadata(RECORD)));
    expect(userRecordStateHash()).toBe(zeroHash);
  });
});

describe('the registry calldata', () => {
  const decode = (data: ReturnType<typeof encodeSetUserRecord>) =>
    decodeFunctionData({ abi: AccountMetadataRegistryAbi, data });

  it.each([
    { name: 'without a handover', handover: undefined, expected: '0x' },
    { name: 'with a handover', handover: HANDOVER, expected: HANDOVER },
  ])('writes a record $name', ({ handover, expected }) => {
    expect(decode(encodeSetUserRecord(USER, RECORD, handover))).toEqual({
      functionName: 'setUserRecord',
      args: [USER, RECORD, expected],
    });
  });

  it('moves a user to another operator with its new shared secret', () => {
    const operator = '0x3333333333333333333333333333333333333333';
    expect(decode(encodeUpdateResolution(USER, operator, RECORD.sharedSecretCommitment, HANDOVER))).toEqual({
      functionName: 'updateResolution',
      args: [USER, operator, RECORD.sharedSecretCommitment, HANDOVER],
    });
  });

  it('publishes an operator entry with the SHA-256 of its public key', async () => {
    const key = toHex(new Uint8Array(OPERATOR_PUBLIC_KEY_BYTES).fill(9));
    const writeContract = vi.fn((_request: unknown) => Promise.resolve(zeroHash));
    const waitForTransactionReceipt = vi.fn(() => Promise.resolve({}));
    const entry = {
      l2Address: toHex(5n, { size: 32 }),
      url: 'https://resolver.example',
      oxidePortal: '0x4444444444444444444444444444444444444444',
    } as const;

    await setResolverOperator(
      { writeContract } as unknown as WalletClient,
      { waitForTransactionReceipt } as unknown as PublicClient,
      USER,
      entry,
      key,
    );

    expect(writeContract.mock.calls[0]![0]).toMatchObject({
      functionName: 'setResolverOperator',
      args: [{ ...entry, publicKeyHash: sha256(key) }, key],
    });
  });
});

describe('the registry and resolver_shared_secret.ts', () => {
  const source = readFileSync(new URL('../solidity/src/periphery/AccountMetadataRegistry.sol', import.meta.url), 'utf8');
  const constant = (name: string) => Number(source.match(new RegExp(`${name} = (\\d+);`))?.[1]);

  it('take a handover and a public key of the same lengths', () => {
    expect(constant('HANDOVER_BYTES')).toBe(RESOLVER_SHARED_SECRET_HANDOVER_BYTES);
    expect(constant('PUBLIC_KEY_BYTES')).toBe(OPERATOR_PUBLIC_KEY_BYTES);
  });
});
