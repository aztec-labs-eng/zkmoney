import { SkyEscrowFactoryAbi } from '@obsidion/l1-contracts/abis/SkyEscrowFactory.js';
import { assertRecoveryCommitment, predictEscrowAddressLocally } from '@obsidion/l1-contracts/escrow.js';

import { type Address, type Hex, type PublicClient, encodeAbiParameters, encodeFunctionData } from 'viem';

export { SkyEscrowAbi } from '@obsidion/l1-contracts/abis/SkyEscrow.js';
export { SkyEscrowFactoryAbi } from '@obsidion/l1-contracts/abis/SkyEscrowFactory.js';
export { SkyWithdrawalExecutorAbi } from '@obsidion/l1-contracts/abis/SkyWithdrawalExecutor.js';

export enum SkyRoute {
  Stake = 0,
  Unstake = 1,
}

export interface SkyEscrowArgs {
  route: SkyRoute;
  recipientCommitment: Hex;
  recoveryCommitment: Hex;
  relayerTip: bigint;
  nonce: Hex;
}

export function assertSkyEscrowArgs(args: SkyEscrowArgs): void {
  assertRecoveryCommitment(args.recoveryCommitment);
}

export function encodeSkyEscrowArgs(args: SkyEscrowArgs): Hex {
  assertSkyEscrowArgs(args);
  return encodeAbiParameters(
    [{ type: 'uint8' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'bytes32' }],
    [args.route, args.recipientCommitment, args.recoveryCommitment, args.relayerTip, args.nonce],
  );
}

export async function predictSkyEscrowAddress(
  publicClient: PublicClient,
  factory: Address,
  args: SkyEscrowArgs,
): Promise<Address> {
  return (await publicClient.readContract({
    address: factory,
    abi: SkyEscrowFactoryAbi,
    functionName: 'predictEscrowAddress',
    args: [args],
  } as any)) as Address;
}

export function predictSkyEscrowAddressLocally(factory: Address, args: SkyEscrowArgs): Address {
  return predictEscrowAddressLocally(factory, encodeSkyEscrowArgs(args));
}

export function encodeSkyEscrowDeploy(args: SkyEscrowArgs): Hex {
  assertSkyEscrowArgs(args);
  return encodeFunctionData({ abi: SkyEscrowFactoryAbi, functionName: 'deployAndExecute', args: [args] });
}
