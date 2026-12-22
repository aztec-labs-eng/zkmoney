import { type Address, type Hex, type PublicClient, encodeFunctionData } from 'viem';

import { DepositSubsidyAbi, SIPAAbi } from './artifacts.js';

export interface SweepArgs {
  token: Address;
  relayer: Address;
  intentData: Hex;
  proofs: Hex;
}

export function encodeSweep(args: SweepArgs): Hex {
  return encodeFunctionData({
    abi: SIPAAbi,
    functionName: 'sweep',
    args: [args.token, args.relayer, args.intentData, args.proofs],
  });
}

export function encodeSweepForSubsidy(sipa: Address, args: SweepArgs): Hex {
  return encodeFunctionData({
    abi: DepositSubsidyAbi,
    functionName: 'sweepForSubsidy',
    args: [sipa, args.token, args.relayer, args.intentData, args.proofs],
  });
}

export interface SubsidizedDeployArgs {
  sipaFactory: Address;
  recoveryCommitment: Hex;
  resweepable: boolean;
}

export function encodeDeployAndSweepForSubsidy(deploy: SubsidizedDeployArgs, args: SweepArgs): Hex {
  return encodeFunctionData({
    abi: DepositSubsidyAbi,
    functionName: 'deployAndSweepForSubsidy',
    args: [
      deploy.sipaFactory,
      deploy.recoveryCommitment,
      deploy.resweepable,
      args.token,
      args.relayer,
      args.intentData,
      args.proofs,
    ],
  });
}

export interface SweepEvent {
  index: bigint;
  amount: bigint;
  blockNumber: bigint;
}

export async function getSipaSweeps(
  publicClient: PublicClient,
  sipa: Address,
  fromBlock: bigint | 'earliest' = 'earliest',
): Promise<SweepEvent[]> {
  const logs = await publicClient.getContractEvents({
    address: sipa,
    abi: SIPAAbi,
    eventName: 'Sweep',
    fromBlock,
    toBlock: 'latest',
  });
  return logs.map(log => ({ index: log.args.index!, amount: log.args.amount!, blockNumber: log.blockNumber! }));
}
