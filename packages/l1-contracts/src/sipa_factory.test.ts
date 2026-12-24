import { describe, expect, it } from 'vitest';
import { decodeFunctionData, getAddress, toFunctionSelector } from 'viem';

import { ISIPAFactoryAbi } from './artifacts.js';
import { DEPLOY_AND_SWEEP_SELECTOR, computeSIPAAddress, encodeDeployAndSweep } from './sipa_factory.js';

describe('computeSIPAAddress', () => {
  // The expected addresses are what a factory's predictSIPA returned on anvil, for a factory deployed at the address.
  const factory = '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512';

  it.each([
    {
      args: {
        implementation: '0xCafac3dD18aC6c6e92c921884f9E4176737C052c',
        intentHash: '0x2222222222222222222222222222222222222222222222222222222222222222',
        recoveryCommitment: '0x0033333333333333333333333333333333333333333333333333333333333333',
        resweepable: true,
      },
      expected: '0xAFA6aD7563a21702F6D5924871Ee1474FB3a8F33',
    },
    {
      args: {
        implementation: '0xCafac3dD18aC6c6e92c921884f9E4176737C052c',
        intentHash: '0x0000000000000000000000000000000000000000000000000000000000000001',
        recoveryCommitment: '0x0000000000000000000000000000000000000000000000000000000000000002',
        resweepable: false,
      },
      expected: '0xC16dFD972fa79618Bfd7048d71A7C16f06675113',
    },
  ] as const)('returns the address that the factory predicts', ({ args, expected }) => {
    expect(computeSIPAAddress(factory, args)).toBe(getAddress(expected));
  });
});

describe('encodeDeployAndSweep', () => {
  const args = {
    recoveryCommitment: '0x0033333333333333333333333333333333333333333333333333333333333333',
    resweepable: true,
    token: getAddress('0x6b175474e89094c44da98b954eedeac495271d0f'),
    relayer: getAddress('0x00000000000000000000000000000000000000fe'),
    intentData: '0x1234',
    proofs: '0xabcdef',
  } as const;

  it('encodes a call that the factory ABI decodes to the same args', () => {
    const decoded = decodeFunctionData({ abi: ISIPAFactoryAbi, data: encodeDeployAndSweep(args) });
    expect(decoded.functionName).toBe('deployAndSweep');
    expect(decoded.args).toEqual([
      args.recoveryCommitment,
      args.resweepable,
      args.token,
      args.relayer,
      args.intentData,
      args.proofs,
    ]);
  });

  it('starts with the selector that the registration rail names', () => {
    expect(encodeDeployAndSweep(args).slice(0, 10)).toBe(DEPLOY_AND_SWEEP_SELECTOR);
    const item = ISIPAFactoryAbi.find(entry => entry.type === 'function' && entry.name === 'deployAndSweep');
    expect(toFunctionSelector(item as never)).toBe(DEPLOY_AND_SWEEP_SELECTOR);
  });
});
