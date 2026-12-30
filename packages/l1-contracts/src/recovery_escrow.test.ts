import { describe, expect, test } from 'vitest';
import { decodeFunctionData, getAbiItem, pad } from 'viem';

import { RecoveryEscrowFactoryAbi } from './artifacts.js';
import { encodeRecoveryEscrowRecover, predictRecoveryEscrow, recoveryEscrowDigest } from './recovery_escrow.js';

const DIGEST_INPUT = {
  escrow: '0x1111111111111111111111111111111111111111',
  chainId: 1n,
  target: '0x2222222222222222222222222222222222222222',
  token: '0x3333333333333333333333333333333333333333',
  deadline: 1_800_000_000n,
} as const;

describe('predictRecoveryEscrow', () => {
  test('predicts the address that RecoveryEscrowFactory.escrowOf returns', () => {
    // The vector of `test_EscrowOfMatchesTheClient` in solidity/test/periphery/RecoveryEscrowFactory.t.sol.
    expect(predictRecoveryEscrow('0x2Be188F65e8A8115c87C7AD4BAe792B842D7e7C1', pad('0xc0'))).toBe(
      '0x6044FdC7273018663ae54931275ce98BFCfD31C3',
    );
  });
});

describe('recoveryEscrowDigest', () => {
  test('binds every field', () => {
    const digest = recoveryEscrowDigest(DIGEST_INPUT);
    const changed = [
      { escrow: DIGEST_INPUT.target },
      { chainId: 2n },
      { target: DIGEST_INPUT.token },
      { token: DIGEST_INPUT.target },
      { deadline: DIGEST_INPUT.deadline + 1n },
    ];

    expect(digest).toBe('0x7e2032da5a2e68c5bb978595a269db41d613aaaf8a52e20ae0448ce75cad129e');
    for (const change of changed) {
      expect(recoveryEscrowDigest({ ...DIGEST_INPUT, ...change })).not.toBe(digest);
    }
  });
});

describe('encodeRecoveryEscrowRecover', () => {
  test('gives each parameter of recover its value', () => {
    const recovery = {
      recoverySalt: pad('0x44'),
      account: '0x5555555555555555555555555555555555555555',
      signature: '0x6666',
      target: DIGEST_INPUT.target,
      token: DIGEST_INPUT.token,
      deadline: DIGEST_INPUT.deadline,
    } as const;
    const { functionName, args } = decodeFunctionData({
      abi: RecoveryEscrowFactoryAbi,
      data: encodeRecoveryEscrowRecover(recovery),
    });

    expect(functionName).toBe('recover');
    const { inputs } = getAbiItem({ abi: RecoveryEscrowFactoryAbi, name: 'recover' });
    expect(Object.fromEntries(inputs.map(({ name }, i) => [name.slice(1), args![i]]))).toEqual(recovery);
  });
});
