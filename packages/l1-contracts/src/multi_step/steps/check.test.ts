import { describe, expect, test } from 'vitest';
import { decodeFunctionData, erc20Abi, zeroAddress } from 'viem';

import { CheckAdapterAbi } from '../../artifacts.js';
import { checkSteps } from './check.js';

describe('check', () => {
  const adapter = '0x9000000000000000000000000000000000000001';
  const token = '0x1000000000000000000000000000000000000001';
  const holder = '0x1111111111111111111111111111111111111111';
  const check = checkSteps({ address: adapter });
  const read = { address: token, abi: erc20Abi, functionName: 'balanceOf', args: [holder] } as const;
  // `balanceOf(holder)`, and the keccak of `abi.encode(uint256(7))`.
  const args = [
    token,
    `0x70a08231000000000000000000000000${'11'.repeat(20)}`,
    '0xa66cc928b5edb82af9bd49922954155ab7b0942694bea4ce44661d9a8736c688',
  ];

  test('holds encodes the read and the hash of its encoded result', () => {
    const step = check.holds(read, 7n);
    expect(
      decodeFunctionData({ abi: CheckAdapterAbi, data: step.encode({ amount: 0n, recipient: zeroAddress }) }),
    ).toEqual({
      functionName: 'check',
      args,
    });
  });
});
