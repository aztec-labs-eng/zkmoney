import { type Address, type Hex, encodeAbiParameters, encodeFunctionData, keccak256, parseAbiParameters } from 'viem';

import { StablecoinWithdrawalExecutorAbi } from '../artifacts.js';
import type { WithdrawArgs } from '@oxide/l1-contracts/oxide_portal.js';

export type StablecoinWithdrawalRecovery = {
  args: WithdrawArgs;
  recoverySalt: Hex;
  account: Address;
  signature: Hex;
  recipient: Address;
  deadline: bigint;
};

export function stablecoinWithdrawalRecoveryDigest(p: {
  executor: Address;
  chainId: bigint;
  withdrawalId: Hex;
  recipient: Address;
  deadline: bigint;
}): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters('address, uint256, bytes32, address, uint256'), [
      p.executor,
      p.chainId,
      p.withdrawalId,
      p.recipient,
      p.deadline,
    ]),
  );
}

export function encodeStablecoinWithdrawalRecover(r: StablecoinWithdrawalRecovery): Hex {
  return encodeFunctionData({
    abi: StablecoinWithdrawalExecutorAbi,
    functionName: 'recover',
    args: [r.args, r.recoverySalt, r.account, r.signature, r.recipient, r.deadline],
  });
}
