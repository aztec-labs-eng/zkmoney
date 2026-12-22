import { type Address, type Hex, type PublicClient, size, zeroHash } from 'viem';

import { type AuthKeyEntry, encodeAddAuthKey, encodeExecuteBatch } from './account.js';
import { RegistrationSIPAAbi } from './artifacts.js';
import { type PackedUserOperation, packU128LimbsToBytes32 } from './entrypoint.js';

export const R1_INSTALL_VERIFICATION_GAS = 155_000n;
export const R1_INSTALL_CALL_GAS_BASE = 390_000n;
export const R1_INSTALL_CALL_GAS_PER_WORD = 145_000n;
export const R1_INSTALL_BATCH_CALL_GAS = 20_000n;

export interface R1InstallGas {
  verification: bigint;
  callBase: bigint;
  callPerWord: bigint;
  batchCall: bigint;
}

export const R1_INSTALL_GAS: R1InstallGas = {
  verification: R1_INSTALL_VERIFICATION_GAS,
  callBase: R1_INSTALL_CALL_GAS_BASE,
  callPerWord: R1_INSTALL_CALL_GAS_PER_WORD,
  batchCall: R1_INSTALL_BATCH_CALL_GAS,
};

export async function readR1InstallGas(publicClient: PublicClient, registrationSIPA: Address): Promise<R1InstallGas> {
  const read = async (
    functionName:
      | 'R1_INSTALL_VERIFICATION_GAS'
      | 'R1_INSTALL_CALL_GAS_BASE'
      | 'R1_INSTALL_CALL_GAS_PER_WORD'
      | 'R1_INSTALL_BATCH_CALL_GAS',
  ) =>
    (await publicClient.readContract({ address: registrationSIPA, abi: RegistrationSIPAAbi, functionName })) as bigint;
  const [verification, callBase, callPerWord, batchCall] = await Promise.all([
    read('R1_INSTALL_VERIFICATION_GAS'),
    read('R1_INSTALL_CALL_GAS_BASE'),
    read('R1_INSTALL_CALL_GAS_PER_WORD'),
    read('R1_INSTALL_BATCH_CALL_GAS'),
  ]);
  return { verification, callBase, callPerWord, batchCall };
}

export function r1InstallCallGas(metadata: Hex, gas: R1InstallGas = R1_INSTALL_GAS): bigint {
  const length = size(metadata);
  const words = Math.ceil(length / 32) + (length >= 32 ? 1 : 0);
  return gas.callBase + gas.callPerWord * BigInt(words);
}

export function buildR1InstallUserOp(
  owner: Address,
  nonce: bigint,
  keys: readonly AuthKeyEntry[],
  gas: R1InstallGas = R1_INSTALL_GAS,
): PackedUserOperation {
  const calls = keys.map(({ key, metadata }) => ({ target: owner, value: 0n, data: encodeAddAuthKey(key, metadata) }));
  const callGas = keys.reduce((total, { metadata }) => total + r1InstallCallGas(metadata, gas), gas.batchCall);
  return {
    sender: owner,
    nonce,
    initCode: '0x',
    callData: encodeExecuteBatch(calls),
    accountGasLimits: packU128LimbsToBytes32(gas.verification, callGas),
    preVerificationGas: 0n,
    gasFees: zeroHash,
    paymasterAndData: '0x',
    signature: '0x',
  };
}
