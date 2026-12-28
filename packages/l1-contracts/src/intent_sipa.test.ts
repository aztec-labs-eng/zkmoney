import { Fr } from '@aztec-labs/foundation/curves/bn254';
import { EthAddress } from '@aztec-labs/foundation/eth-address';
import { type Address, type Hex, decodeFunctionData, getAddress, multicall3Abi } from 'viem';
import { describe, expect, it } from 'vitest';

import { computeIntentSIPAAddress, encodeIntentDeploySIPA } from './intent_sipa.js';
import { computeIntentSIPAAddress as computeIntentSIPAEthAddress } from './intent_sipa_address.js';
import { L1OperationCondition } from './l1_operation_calldata.js';
import { buildSipaDeployAndSweepOperation } from './sipa_sweep_operation.js';

// The expected addresses are what the intent SIPAFactory's predictSIPA returned on anvil, for a factory deployed at
// the address.
const factory = '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512';
const vectors = [
  {
    args: {
      implementation: '0x1111111111111111111111111111111111111111',
      intentHash: '0x2222222222222222222222222222222222222222222222222222222222222222',
      recoveryCommitment: '0x0033333333333333333333333333333333333333333333333333333333333333',
      rollupVersion: 679261766n,
      resweepable: true,
      forwardingTable: '0x4444444444444444444444444444444444444444',
    },
    expected: '0xBA531Aade969cE7417b054Ef3ca3F4d2d6c06031',
  },
  {
    args: {
      implementation: '0x5555555555555555555555555555555555555555',
      intentHash: '0x0000000000000000000000000000000000000000000000000000000000000001',
      recoveryCommitment: '0x0000000000000000000000000000000000000000000000000000000000000002',
      rollupVersion: 1n,
      resweepable: false,
      forwardingTable: '0x6666666666666666666666666666666666666666',
    },
    expected: '0xbE15065cBeF73907C9eb96a9bdE1641dC9A126DC',
  },
] as const;

describe('computeIntentSIPAAddress', () => {
  it.each(vectors)('returns the address that the factory predicts', ({ args, expected }) => {
    expect(computeIntentSIPAAddress(factory, args)).toBe(getAddress(expected));
    const address = computeIntentSIPAEthAddress({
      sipaFactory: EthAddress.fromString(factory),
      implementation: EthAddress.fromString(args.implementation),
      intentHash: Buffer.from(args.intentHash.slice(2), 'hex'),
      recoveryCommitment: Fr.fromHexString(args.recoveryCommitment),
      rollupVersion: args.rollupVersion,
      resweepable: args.resweepable,
      forwardingTable: EthAddress.fromString(args.forwardingTable),
    });
    expect(getAddress(address.toString())).toBe(getAddress(expected));
  });
});

describe('buildSipaDeployAndSweepOperation', () => {
  it('batches an intent-factory SIPA deploy with its clone args', () => {
    const sipa = getAddress(vectors[0].expected);
    const token = '0x8888888888888888888888888888888888888888';
    const operation = buildSipaDeployAndSweepOperation({
      sipa,
      sweepArgs: { token, relayer: factory, intentData: '0x01', proofs: '0x' },
      payoutToken: token,
      condition: L1OperationCondition.balance(EthAddress.fromString(token), EthAddress.fromString(sipa)),
      sipaFactory: factory,
      deployArgs: vectors[0].args,
    });
    const batch = decodeFunctionData({ abi: multicall3Abi, data: `0x${operation.calldata.toString('hex')}` });
    const [deploy, sweep] = batch.args![0] as readonly { target: Address; callData: Hex }[];
    expect(deploy).toMatchObject({ target: getAddress(factory), callData: encodeIntentDeploySIPA(vectors[0].args) });
    expect(sweep.target).toBe(sipa);
  });
});
