import { type Hex, decodeFunctionData, encodeAbiParameters, keccak256, size, slice, toHex } from 'viem';
import { describe, expect, it } from 'vitest';

import { RelayWithdrawalAdapterAbi } from './artifacts.js';
import {
  RELAY_WITHDRAWAL_MAX_USER_PAYLOAD_BYTES,
  type RelayWithdrawal,
  encodeRelayWithdrawal,
  relayWithdrawalCalldata,
} from './relay_withdrawal.js';

const word = (label: string): Hex => keccak256(toHex(label));
const bytes = (length: number): Hex => toHex(Uint8Array.from({ length }, (_, i) => (i % 255) + 1));

const teeSignature = `${word('r')}${word('s').slice(2)}1c` as Hex;
const witness = {
  epoch: 3n,
  numCheckpointsInEpoch: 2n,
  leafIndex: 5n,
  path: [word('a'), word('b'), word('c')],
};

function withdrawalOf(userPayload: Hex): RelayWithdrawal {
  return {
    adapter: '0x0000000000000000000000000000000000001111',
    portal: '0x0000000000000000000000000000000000002222',
    content: {
      executor: '0x0000000000000000000000000000000000003333',
      userPayloadHash: word('userPayloadHash'),
      amount: 1000n,
      proverTip: 7n,
      randomness: 0xdec0den,
    },
    userPayload,
    checkpointNumber: 11n,
    withdrawalId: word('withdrawalId'),
    teeSignature,
  };
}

describe('encodeRelayWithdrawal', () => {
  it.each([
    [0, 'withdraw4'],
    [64, 'withdraw4'],
    [101, 'withdraw4'],
    [128, 'withdraw4'],
    [129, 'withdraw32'],
    [1024, 'withdraw32'],
    [1025, 'withdraw128'],
    [4096, 'withdraw128'],
  ])('a user payload of %i bytes goes through %s, and the adapter decodes it with the witness', (length, name) => {
    const withdrawal = withdrawalOf(bytes(length));
    const call = encodeRelayWithdrawal(withdrawal);

    const decoded = decodeFunctionData({
      abi: RelayWithdrawalAdapterAbi,
      data: relayWithdrawalCalldata(call, witness),
    });

    expect(call.target).toBe(withdrawal.adapter);
    expect(decoded.functionName).toBe(name);
    const [fixed, , epoch, numCheckpointsInEpoch, leafIndex, path] = decoded.args;
    const words = decoded.args[1] as readonly Hex[];
    expect(fixed).toEqual({
      portal: withdrawal.portal,
      content: withdrawal.content,
      userPayloadLength: BigInt(length),
      checkpointNumber: withdrawal.checkpointNumber,
      withdrawalId: withdrawal.withdrawalId,
      teeSignatureR: word('r'),
      teeSignatureS: word('s'),
      teeSignatureV: 0x1c,
    });
    const payloadWords = `0x${words.map(w => w.slice(2)).join('')}` as Hex;
    expect(length === 0 ? '0x' : slice(payloadWords, 0, length)).toBe(withdrawal.userPayload);
    expect(BigInt(length === size(payloadWords) ? 0 : slice(payloadWords, length))).toBe(0n);
    expect({ epoch, numCheckpointsInEpoch, leafIndex, path }).toEqual(witness);
  });

  it('encodes only static arguments, so the witness can follow them', () => {
    const call = encodeRelayWithdrawal(withdrawalOf(bytes(64)));
    expect(size(call.args)).toBe((12 + 4) * 32);
  });

  it('appends the witness as an ABI encoder does', () => {
    const call = encodeRelayWithdrawal(withdrawalOf(bytes(64)));
    const selector = slice(relayWithdrawalCalldata(call, witness), 0, 4);
    const abiFunction = RelayWithdrawalAdapterAbi.find(item => item.type === 'function' && item.name === 'withdraw4')!;
    const { args } = decodeFunctionData({
      abi: RelayWithdrawalAdapterAbi,
      data: relayWithdrawalCalldata(call, witness),
    });

    expect(relayWithdrawalCalldata(call, witness)).toBe(
      `${selector}${encodeAbiParameters(abiFunction.inputs, args as never).slice(2)}`,
    );
  });

  it('rejects a user payload that no adapter function holds', () => {
    expect(() => encodeRelayWithdrawal(withdrawalOf(bytes(RELAY_WITHDRAWAL_MAX_USER_PAYLOAD_BYTES + 1)))).toThrow(
      /exceeds the 4096 bytes/,
    );
  });

  it.each([64, 66])('rejects a TEE signature of %i bytes', length => {
    expect(() => encodeRelayWithdrawal({ ...withdrawalOf(bytes(64)), teeSignature: bytes(length) })).toThrow(
      /exactly 65 bytes/,
    );
  });
});
